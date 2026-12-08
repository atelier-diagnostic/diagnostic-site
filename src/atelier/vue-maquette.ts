// Vue « Maquette » : le site comme une maquette d'étude posée sur la table.
// Le plan composé dans l'atelier (fond, cadastre, commerces…) est rendu en
// image et plaqué sur le relief ; le bloc est découpé en carré ou en rond,
// avec ses tranches ; le bâti et les arbres en volumes blancs et verts doux ;
// lumière du soleil de l'atelier, ombres douces, fond papier. Export PNG.
// Inspiration : Paper Terrain (Alexander Chen).

import * as THREE from "three";
import maplibregl from "maplibre-gl";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { altitudesMixtes, TAILLE_TUILE, type SourceAlt } from "./relief-dem";
import { copierImages } from "./mise-en-page";
import { RenduVeloute } from "./rendu-veloute";
import type { ArbreOsm } from "../modules/soleil/fetch";

export interface DonneesMaquette {
  map: maplibregl.Map;
  lat: number;
  lon: number;
  rayonM: number;
  label: string;
  source: SourceAlt;
  batiments: { ring: [number, number][]; h: number }[];
  arbres: ArbreOsm[];
  soleil: { azimuthDeg: number; elevationDeg: number } | null;
}

type Forme = "carre" | "rond";
const C = 20037508.342789244;
const NEUTRE = 0xf3f0ea;
const TRANCHE = 0xe9e0cf;
const FOND = "#e8e3d9";

// --- Relief ------------------------------------------------------------------------------
interface Relief {
  /** Altitude (m) au point local (x est, z sud, en mètres depuis le centre). */
  h(x: number, z: number): number;
  min: number;
  max: number;
}

async function chargerRelief(lat: number, lon: number, demi: number, source: SourceAlt): Promise<Relief> {
  const k = 1 / Math.cos((lat * Math.PI) / 180);
  const cx = (lon * C) / 180, cy = (Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) * C) / Math.PI;
  const d = demi * 1.08 * k;
  // Pixel visé : ≈ 1/200 du côté, entre les zooms 12 et 17.
  const pxVise = (2 * d) / 200;
  const z = Math.max(12, Math.min(17, Math.round(Math.log2((2 * C) / (TAILLE_TUILE * pxVise)))));
  const t = (2 * C) / 2 ** z;
  const x0 = Math.floor((cx - d + C) / t), x1 = Math.floor((cx + d + C) / t);
  const y0 = Math.floor((C - (cy + d)) / t), y1 = Math.floor((C - (cy - d)) / t);
  const W = (x1 - x0 + 1) * TAILLE_TUILE, H = (y1 - y0 + 1) * TAILLE_TUILE;
  const g = new Float32Array(W * H).fill(NaN);
  const promesses: Promise<void>[] = [];
  for (let ty = y0; ty <= y1; ty++)
    for (let tx = x0; tx <= x1; tx++)
      promesses.push(
        altitudesMixtes(z, tx, ty, source).then(
          ({ alt }) => {
            const ox = (tx - x0) * TAILLE_TUILE, oy = (ty - y0) * TAILLE_TUILE;
            for (let j = 0; j < TAILLE_TUILE; j++)
              for (let i = 0; i < TAILLE_TUILE; i++) {
                const v = alt[j * TAILLE_TUILE + i];
                g[(oy + j) * W + ox + i] = Number.isFinite(v) && v > -1000 && v < 9000 ? v : NaN;
              }
          },
          () => undefined,
        ),
      );
  await Promise.all(promesses);
  // Trous : valeur moyenne (une tuile refusée ne fait pas un gouffre).
  let s = 0, n = 0;
  for (const v of g) if (!Number.isNaN(v)) (s += v), n++;
  if (!n) throw new Error("Altitudes IGN indisponibles");
  const moy = s / n;
  for (let i = 0; i < g.length; i++) if (Number.isNaN(g[i])) g[i] = moy;
  const pxM = t / TAILLE_TUILE;
  const gx0 = -C + x0 * t, gy0 = C - y0 * t;
  const h = (x: number, zz: number) => {
    // Local (m au sol) → Mercator → pixel de grille ; interpolation bilinéaire.
    const mx = cx + x * k, my = cy - zz * k;
    const fi = Math.max(0, Math.min(W - 1.001, (mx - gx0) / pxM - 0.5));
    const fj = Math.max(0, Math.min(H - 1.001, (gy0 - my) / pxM - 0.5));
    const i = Math.floor(fi), j = Math.floor(fj), u = fi - i, v = fj - j;
    const a = g[j * W + i], b = g[j * W + i + 1], c2 = g[(j + 1) * W + i], d2 = g[(j + 1) * W + i + 1];
    return a * (1 - u) * (1 - v) + b * u * (1 - v) + c2 * (1 - u) * v + d2 * u * v;
  };
  let min = Infinity, max = -Infinity;
  for (let j = -10; j <= 10; j++)
    for (let i = -10; i <= 10; i++) {
      const v = h((i / 10) * demi, (j / 10) * demi);
      min = Math.min(min, v);
      max = Math.max(max, v);
    }
  return { h, min, max };
}

// --- Plan plaqué : la carte de l'atelier rendue en image ----------------------------------
async function rendrePlan(src: maplibregl.Map, lat: number, lon: number, demi: number, cote: number): Promise<HTMLCanvasElement> {
  const style = src.getStyle();
  style.layers = style.layers.filter((l) => (l.type as string) !== "custom" && l.type !== "fill-extrusion" && !l.id.startsWith("cadre-"));
  delete (style as { terrain?: unknown }).terrain;
  const div = document.createElement("div");
  div.style.cssText = `position:fixed;left:-${cote + 50}px;top:0;width:${cote}px;height:${cote}px;pointer-events:none;`;
  document.body.appendChild(div);
  // MapLibre : monde de 512 px au zoom 0. On cadre 10 % plus large, puis on recadre
  // exactement sur les coins du bloc projetés par la carte elle-même.
  const mpp = (2 * demi * 1.1) / cote;
  const zoom = Math.log2((78271.51696 * Math.cos((lat * Math.PI) / 180)) / mpp);
  const hors = new maplibregl.Map({
    container: div,
    style,
    center: [lon, lat],
    zoom,
    interactive: false,
    attributionControl: false,
    pixelRatio: 1,
    fadeDuration: 0,
    canvasContextAttributes: { preserveDrawingBuffer: true },
  });
  copierImages(src, hors);
  try {
    await new Promise<void>((ok) => {
      const fin = setTimeout(ok, 25_000); // tuiles lentes : on prend ce qui est là
      hors.once("idle", () => (clearTimeout(fin), ok()));
    });
    const c = document.createElement("canvas");
    c.width = c.height = cote;
    const k = 1 / Math.cos((lat * Math.PI) / 180);
    const cx = (lon * C) / 180, cy = (Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) * C) / Math.PI;
    const versLonLat = (mx: number, my: number): [number, number] => [
      (mx / C) * 180,
      (Math.atan(Math.exp((my / C) * Math.PI)) * 360) / Math.PI - 90,
    ];
    const no = hors.project(versLonLat(cx - demi * k, cy + demi * k));
    const se = hors.project(versLonLat(cx + demi * k, cy - demi * k));
    const toile = hors.getCanvas();
    const rx = toile.width / hors.getContainer().clientWidth;
    c.getContext("2d")!.drawImage(toile, no.x * rx, no.y * rx, (se.x - no.x) * rx, (se.y - no.y) * rx, 0, 0, cote, cote);
    return c;
  } finally {
    hors.remove();
    div.remove();
  }
}

/** Grain de papier : bruit doux sur le fond. */
function papier(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  g.fillStyle = FOND;
  g.fillRect(0, 0, w, h);
  const img = g.getImageData(0, 0, w, h);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (Math.random() - 0.5) * 9;
    img.data[i] += n;
    img.data[i + 1] += n;
    img.data[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
  return c;
}

// --- Géométries --------------------------------------------------------------------------
function dessus(forme: Forme, demi: number, r: Relief, z0: number, exag: number): THREE.BufferGeometry {
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  const pt = (x: number, z: number) => {
    pos.push(x, (r.h(x, z) - z0) * exag, z);
    uv.push((x + demi) / (2 * demi), 1 - (z + demi) / (2 * demi));
  };
  if (forme === "carre") {
    const N = 200;
    for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) pt(-demi + (2 * demi * i) / N, -demi + (2 * demi * j) / N);
    for (let j = 0; j < N; j++)
      for (let i = 0; i < N; i++) {
        const a = j * (N + 1) + i, b = a + 1, c = a + N + 1, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
  } else {
    const A = 256, R = 100; // secteurs, anneaux
    pt(0, 0);
    for (let k = 1; k <= R; k++)
      for (let s = 0; s < A; s++) {
        const a = (2 * Math.PI * s) / A, rr = (demi * k) / R;
        pt(rr * Math.cos(a), rr * Math.sin(a));
      }
    const v = (k: number, s: number) => (k === 0 ? 0 : 1 + (k - 1) * A + (s % A));
    for (let s = 0; s < A; s++) idx.push(0, v(1, s + 1), v(1, s));
    for (let k = 1; k < R; k++)
      for (let s = 0; s < A; s++) idx.push(v(k, s), v(k, s + 1), v(k + 1, s), v(k, s + 1), v(k + 1, s + 1), v(k + 1, s));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Tranches du bloc : du bord du dessus jusqu'au socle. */
function tranches(forme: Forme, demi: number, r: Relief, z0: number, exag: number, bas: number): THREE.BufferGeometry {
  const bord: [number, number][] = [];
  if (forme === "carre") {
    const N = 200;
    for (let i = 0; i < N; i++) bord.push([-demi + (2 * demi * i) / N, -demi]);
    for (let i = 0; i < N; i++) bord.push([demi, -demi + (2 * demi * i) / N]);
    for (let i = 0; i < N; i++) bord.push([demi - (2 * demi * i) / N, demi]);
    for (let i = 0; i < N; i++) bord.push([-demi, demi - (2 * demi * i) / N]);
  } else for (let s = 0; s < 256; s++) bord.push([demi * Math.cos((2 * Math.PI * s) / 256), demi * Math.sin((2 * Math.PI * s) / 256)]);
  const pos: number[] = [], idx: number[] = [];
  bord.forEach(([x, z]) => pos.push(x, (r.h(x, z) - z0) * exag, z, x, bas, z));
  const n = bord.length;
  for (let i = 0; i < n; i++) {
    const a = 2 * i, b = 2 * ((i + 1) % n);
    idx.push(a, a + 1, b, b, a + 1, b + 1);
  }
  // Fond du socle.
  const c0 = pos.length / 3;
  pos.push(0, bas, 0);
  for (let i = 0; i < n; i++) idx.push(c0, 2 * ((i + 1) % n) + 1, 2 * i + 1);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// --- Vue ---------------------------------------------------------------------------------
export async function ouvrirVueMaquette(d: DonneesMaquette): Promise<void> {
  // Même repère que le relief et le plan : Mercator ramené au sol (× cos φ0).
  const cosφ = Math.cos((d.lat * Math.PI) / 180);
  const merY = (lat: number) => (Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) * C) / Math.PI;
  const cy0 = merY(d.lat);
  const loc = (lon: number, lat: number): [number, number] => [((lon - d.lon) * C * cosφ) / 180, -(merY(lat) - cy0) * cosφ];
  let forme: Forme = "carre";
  let ortho = false;
  let exag = 1;

  // Interface.
  const racine = document.createElement("div");
  racine.className = "vm";
  racine.innerHTML = `
    <div class="vm-barre">
      <strong>Maquette · ${d.label.replace(/</g, "&lt;")}</strong>
      <div class="segmented seg-sm" role="group" aria-label="Forme du socle">
        <button type="button" data-forme="carre" aria-pressed="true">Carré</button>
        <button type="button" data-forme="rond" aria-pressed="false">Rond</button>
      </div>
      <div class="segmented seg-sm" role="group" aria-label="Projection">
        <button type="button" data-proj="persp" aria-pressed="true">Perspective</button>
        <button type="button" data-proj="ortho" aria-pressed="false">Axonométrie</button>
      </div>
      <div class="segmented seg-sm" role="group" aria-label="Exagération du relief">
        <button type="button" data-exag="1" aria-pressed="true">Relief ×1</button>
        <button type="button" data-exag="2" aria-pressed="false">×2</button>
      </div>
      <label class="vm-lumiere" title="Profondeur de champ : net au centre de l'image, de plus en plus flou devant et derrière">Flou <input type="range" min="0" max="1" step="0.05" value="0.5" data-vm="flou" /></label>
      <label class="vm-lumiere">Lumière <input type="range" min="0.6" max="2" step="0.05" value="1.1" data-vm="lumiere" /></label>
      <button type="button" class="at-bouton" data-vm="png">Exporter PNG</button>
      <button type="button" class="at-bouton" data-vm="fermer">Fermer</button>
    </div>
    <div class="vm-scene"></div>
    <p class="vm-etat">Préparation de la maquette…</p>`;
  document.body.appendChild(racine);
  const scene3 = racine.querySelector<HTMLElement>(".vm-scene")!;
  const etat = racine.querySelector<HTMLElement>(".vm-etat")!;
  scene3.style.backgroundImage = `url(${papier(512, 512).toDataURL()})`;

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.LinearToneMapping;
  const CLE_LUMIERE = "atelier:maquette-lumiere";
  let lumiere = 1.1;
  try {
    const v = Number(localStorage.getItem(CLE_LUMIERE));
    if (v >= 0.6 && v <= 2) lumiere = v;
  } catch { /* stockage indisponible */ }
  renderer.toneMappingExposure = lumiere;
  // Rendu velouté : profondeur de champ, contrastes adoucis, grain de papier.
  const veloute = new RenduVeloute(renderer);
  const CLE_FLOU = "atelier:maquette-flou";
  try {
    const v = localStorage.getItem(CLE_FLOU);
    if (v !== null && Number(v) >= 0 && Number(v) <= 1) veloute.flou = Number(v);
  } catch { /* stockage indisponible */ }
  const PLAGE = () => demi * 0.7;
  scene3.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const demi = d.rayonM;
  const persp = new THREE.PerspectiveCamera(28, 1, demi / 50, demi * 40);
  const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, -demi * 40, demi * 40);
  let camera: THREE.Camera = persp;
  persp.position.set(demi * 2.5, demi * 2.1, demi * 3.0);
  const controles = new OrbitControls(persp, renderer.domElement);
  controles.enableDamping = true;
  controles.maxPolarAngle = Math.PI * 0.47;
  controles.target.set(0, 0, 0);

  // Lumières : ciel doux, soleil de l'atelier (ou d'après-midi), ombres douces.
  scene.add(new THREE.HemisphereLight(0xfbf8f2, 0xc9c0b0, 1.6));
  const soleil = new THREE.DirectionalLight(0xfff3e0, 1.6);
  const az = ((d.soleil && d.soleil.elevationDeg > 3 ? d.soleil.azimuthDeg : 215) * Math.PI) / 180;
  const el = ((d.soleil && d.soleil.elevationDeg > 3 ? Math.max(12, d.soleil.elevationDeg) : 38) * Math.PI) / 180;
  soleil.position.set(Math.sin(az) * Math.cos(el) * demi * 4, Math.sin(el) * demi * 4, -Math.cos(az) * Math.cos(el) * demi * 4);
  soleil.castShadow = true;
  soleil.shadow.mapSize.set(4096, 4096);
  soleil.shadow.radius = 6;
  soleil.shadow.bias = -0.0004;
  soleil.shadow.normalBias = 0.6;
  const sc = soleil.shadow.camera as THREE.OrthographicCamera;
  sc.left = sc.bottom = -demi * 1.6;
  sc.right = sc.top = demi * 1.6;
  sc.near = demi * 0.5;
  sc.far = demi * 9;
  scene.add(soleil);

  const groupe = new THREE.Group();
  scene.add(groupe);
  let relief: Relief | null = null;
  let texture: THREE.CanvasTexture | null = null;
  let tourne = true;
  let anim = 0;

  const taille = () => {
    const w = scene3.clientWidth, h = scene3.clientHeight;
    renderer.setSize(w, h);
    veloute.setSize(renderer.domElement.width, renderer.domElement.height);
    persp.aspect = w / h;
    persp.updateProjectionMatrix();
    const v = demi * 1.75;
    orthoCam.left = (-v * w) / h;
    orthoCam.right = (v * w) / h;
    orthoCam.top = v;
    orthoCam.bottom = -v;
    orthoCam.updateProjectionMatrix();
  };
  const ro = new ResizeObserver(taille);
  ro.observe(scene3);
  taille();

  function construire(): void {
    if (!relief || !texture) return;
    groupe.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
    });
    groupe.clear();
    const z0 = relief.min;
    const epaisseur = Math.max(demi * 0.06, (relief.max - relief.min) * exag * 0.25 + demi * 0.04);
    const bas = -epaisseur;
    const top = new THREE.Mesh(dessus(forme, demi, relief, z0, exag), new THREE.MeshStandardMaterial({
        map: texture,
        // Le plan garde ses couleurs même sous un soleil bas : une part propre, le reste éclairé (ombres).
        emissiveMap: texture,
        emissive: 0xffffff,
        emissiveIntensity: 0.55,
        color: 0xbbbbbb,
        roughness: 0.95,
        metalness: 0,
      }));
    top.receiveShadow = true;
    top.castShadow = true;
    groupe.add(top);
    // Tranches carton : un peu d'émission pour qu'elles restent claires à contre-jour.
    const cote = new THREE.Mesh(
      tranches(forme, demi, relief, z0, exag, bas),
      new THREE.MeshStandardMaterial({ color: TRANCHE, roughness: 1, side: THREE.DoubleSide, emissive: 0x3a342a, emissiveIntensity: 0.35 }),
    );
    cote.castShadow = true;
    cote.receiveShadow = true;
    groupe.add(cote);
    // Ombre portée sur la table.
    const table = new THREE.Mesh(new THREE.PlaneGeometry(demi * 12, demi * 12), new THREE.ShadowMaterial({ opacity: 0.16 }));
    table.rotation.x = -Math.PI / 2;
    table.position.y = bas - 0.01;
    table.receiveShadow = true;
    groupe.add(table);
    // Le bloc en entier, quelle que soit la forme.
    const dedans = (x: number, z: number) => (forme === "carre" ? Math.abs(x) <= demi && Math.abs(z) <= demi : Math.hypot(x, z) <= demi);
    const r = relief;
    // Bâti : volumes blancs grège, posés au point le plus bas de leur emprise.
    const geoms: THREE.BufferGeometry[] = [];
    for (const b of d.batiments) {
      const pts = b.ring.map(([lo, la]) => loc(lo, la));
      const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length, cz = pts.reduce((s, p) => s + p[1], 0) / pts.length;
      if (!dedans(cx, cz) || pts.length < 4) continue;
      const shape = new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, -z)));
      const sol = Math.min(...pts.filter(([x, z]) => dedans(x, z)).map(([x, z]) => r.h(x, z)), r.h(cx, cz));
      const g = new THREE.ExtrudeGeometry(shape, { depth: Math.max(2.5, b.h) * exag + 1, bevelEnabled: false });
      g.rotateX(-Math.PI / 2);
      g.translate(0, (sol - z0) * exag - 1, 0);
      geoms.push(g);
    }
    if (geoms.length) {
      const fusion = fusionner(geoms);
      const bati = new THREE.Mesh(fusion, new THREE.MeshStandardMaterial({ color: NEUTRE, roughness: 0.9, flatShading: true }));
      bati.castShadow = true;
      bati.receiveShadow = true;
      groupe.add(bati);
      const aretes = new THREE.LineSegments(new THREE.EdgesGeometry(fusion, 35), new THREE.LineBasicMaterial({ color: 0xb3ada3, transparent: true, opacity: 0.5 }));
      groupe.add(aretes);
    }
    // Arbres : houppiers doux (sphère aplatie, cône pour les résineux), sans tronc.
    const feuillus: THREE.Matrix4[] = [], resineux: THREE.Matrix4[] = [];
    for (const a of d.arbres) {
      const [x, z] = loc(a.lon, a.lat);
      if (!dedans(x, z)) continue;
      const h = Math.max(4, a.hauteur ?? 8), rr = Math.max(1.5, (a.couronne ?? h * 0.6) / 2);
      const y = (r.h(x, z) - z0) * exag;
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(x, y + (a.resineux ? h * 0.5 : h - rr * 0.85) * exag, z),
        new THREE.Quaternion(),
        new THREE.Vector3(rr, a.resineux ? h * 0.5 * exag : rr * 0.85 * exag, rr),
      );
      (a.resineux ? resineux : feuillus).push(m);
    }
    const inst = (geo: THREE.BufferGeometry, couleur: number, l: THREE.Matrix4[]) => {
      if (!l.length) return;
      const im = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ color: couleur, roughness: 1, flatShading: true }), l.length);
      l.forEach((m, i) => im.setMatrixAt(i, m));
      im.castShadow = true;
      im.receiveShadow = true;
      groupe.add(im);
    };
    inst(new THREE.IcosahedronGeometry(1, 1), 0x9fbf7a, feuillus);
    inst(new THREE.ConeGeometry(1, 2, 8), 0x5f7f5a, resineux);
    // Le bloc posé : centre de la vue sur son milieu.
    controles.target.set(0, ((relief.max - relief.min) * exag) / 3, 0);
  }

  function rendu(): void {
    anim = requestAnimationFrame(rendu);
    if (tourne && !ortho) {
      // Lente rotation tant qu'on ne touche pas à la maquette.
      const a = 0.0012;
      const p = persp.position.clone().sub(controles.target);
      p.applyAxisAngle(new THREE.Vector3(0, 1, 0), a);
      persp.position.copy(controles.target).add(p);
    }
    controles.update();
    if (ortho) {
      // Axonométrie : direction de la caméra perspective, sans fuyantes.
      const dir = persp.position.clone().sub(controles.target).normalize();
      orthoCam.position.copy(controles.target).addScaledVector(dir, demi * 10);
      orthoCam.lookAt(controles.target);
    }
    veloute.render(scene, camera as THREE.PerspectiveCamera | THREE.OrthographicCamera, PLAGE());
  }
  controles.addEventListener("start", () => (tourne = false));

  const fermer = () => {
    cancelAnimationFrame(anim);
    ro.disconnect();
    controles.dispose();
    veloute.dispose();
    renderer.dispose();
    texture?.dispose();
    racine.remove();
    document.removeEventListener("keydown", echap);
  };
  const echap = (e: KeyboardEvent) => e.key === "Escape" && fermer();
  document.addEventListener("keydown", echap);
  racine.querySelector('[data-vm="fermer"]')!.addEventListener("click", fermer);
  const groupeBoutons = (attr: string, f: (v: string) => void) =>
    racine.querySelectorAll<HTMLButtonElement>(`[${attr}]`).forEach((b) =>
      b.addEventListener("click", () => {
        racine.querySelectorAll(`[${attr}]`).forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
        f(b.getAttribute(attr)!);
      }),
    );
  const curseur = racine.querySelector<HTMLInputElement>('[data-vm="lumiere"]')!;
  curseur.value = String(lumiere);
  curseur.addEventListener("input", () => {
    lumiere = Number(curseur.value);
    renderer.toneMappingExposure = lumiere;
    try { localStorage.setItem(CLE_LUMIERE, String(lumiere)); } catch { /* stockage indisponible */ }
  });
  const curseurFlou = racine.querySelector<HTMLInputElement>('[data-vm="flou"]')!;
  curseurFlou.value = String(veloute.flou);
  curseurFlou.addEventListener("input", () => {
    veloute.flou = Number(curseurFlou.value);
    try { localStorage.setItem(CLE_FLOU, String(veloute.flou)); } catch { /* stockage indisponible */ }
  });
  groupeBoutons("data-forme", (v) => ((forme = v as Forme), construire()));
  groupeBoutons("data-exag", (v) => ((exag = Number(v)), construire()));
  groupeBoutons("data-proj", (v) => {
    ortho = v === "ortho";
    camera = ortho ? orthoCam : persp;
  });
  racine.querySelector('[data-vm="png"]')!.addEventListener("click", () => {
    // Image 2 × l'écran, sur le fond papier.
    const w = scene3.clientWidth, h = scene3.clientHeight, f = 2;
    const pr = renderer.getPixelRatio();
    renderer.setPixelRatio(f * pr);
    renderer.setSize(w, h, false);
    veloute.setSize(renderer.domElement.width, renderer.domElement.height);
    veloute.render(scene, camera as THREE.PerspectiveCamera | THREE.OrthographicCamera, PLAGE());
    const c = document.createElement("canvas");
    c.width = renderer.domElement.width;
    c.height = renderer.domElement.height;
    const g = c.getContext("2d")!;
    g.drawImage(papier(c.width, c.height), 0, 0);
    g.drawImage(renderer.domElement, 0, 0);
    renderer.setPixelRatio(pr);
    taille();
    c.toBlob((blob) => {
      if (!blob) return;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `maquette-${forme}-${new Date().toISOString().slice(0, 10)}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    }, "image/png");
  });

  rendu();
  try {
    etat.textContent = "Relief et plan…";
    const [rel, plan] = await Promise.all([chargerRelief(d.lat, d.lon, demi, d.source), rendrePlan(d.map, d.lat, d.lon, demi, 2048)]);
    relief = rel;
    texture = new THREE.CanvasTexture(plan);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
    construire();
    etat.textContent = "Glisser pour tourner, molette pour zoomer · Échap pour fermer.";
  } catch (e) {
    etat.textContent = `Maquette impossible : ${(e as Error).message}.`;
  }
}

/** Fusion de géométries indexées en une seule (une matière, un appel de dessin). */
function fusionner(geoms: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [], idx: number[] = [];
  let base = 0;
  for (const g0 of geoms) {
    const g = g0.index ? g0.toNonIndexed() : g0;
    g.computeVertexNormals();
    const p = g.attributes.position.array, n = g.attributes.normal.array;
    for (let i = 0; i < p.length; i++) pos.push(p[i]);
    for (let i = 0; i < n.length; i++) nor.push(n[i]);
    const cnt = p.length / 3;
    for (let i = 0; i < cnt; i++) idx.push(base + i);
    base += cnt;
    g.dispose();
    g0.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  out.setIndex(idx);
  return out;
}
