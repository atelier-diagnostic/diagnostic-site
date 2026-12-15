// Coupe perspective : la ville vue au-delà du plan de coupe A → B, en dessin au
// trait (faces de la couleur du papier, arêtes grises, parties cachées masquées),
// avec le trait de coupe épais au premier plan : sol coupé et bâtiments coupés.
//
// Repère : u le long de A → B, v vers le regard (à gauche de A → B, comme la
// coupe 2D : A à gauche du dessin, B à droite). En three.js : X = u, Y = haut,
// Z = −v ; la caméra est devant le plan (Z > 0) et regarde vers −Z.
//
// Données : relief LiDAR HD (complété par le RGE ALTI) ou RGE ALTI seul, lu sur
// les mêmes tuiles que la coupe 2D ; bâti BD TOPO® du périmètre d'analyse
// (extrudé, toit plat, posé au point bas de son emprise) ; arbres de l'atelier.
// Aucune donnée inventée : ce qui n'est pas chargé n'est pas dessiné.

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { Line2 } from "three/examples/jsm/lines/Line2.js";
import { LineGeometry } from "three/examples/jsm/lines/LineGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { altitudesMixtes, TAILLE_TUILE, LIBELLES_ALT, type SourceAlt } from "./relief-dem";
import type { ArbreOsm } from "../modules/soleil/fetch";

export interface DonneesCoupePerspective {
  a: [number, number];
  b: [number, number];
  source: SourceAlt;
  /** Bâti du périmètre d'analyse (Polygon, propriété h en m). */
  bati: GeoJSON.FeatureCollection | null;
  arbres: ArbreOsm[];
  label: string;
  /** Profondeur de départ (m). */
  profondeur?: number;
}

const C = 20037508.342789244;
const PAPIER = 0xf7f6f3;
const PAPIER_CSS = "#f7f6f3";
const ENCRE = 0x1d1d1f;
const PROFONDEURS = [50, 100, 200, 400] as const;
const H_ARBRE = 10, D_HOUPPIER = 7;

const merc = (lon: number, lat: number): [number, number] => [(lon * C) / 180, (Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) * C) / Math.PI];

// --- Repère de la coupe ------------------------------------------------------------------
interface Repere {
  L: number;
  /** (lon, lat) → (u, v) en mètres. */
  uv(lon: number, lat: number): [number, number];
  /** (u, v) → Mercator. */
  merc(u: number, v: number): [number, number];
}
function repere(a: [number, number], b: [number, number]): Repere {
  const cos = Math.cos((a[1] * Math.PI) / 180);
  const [ax, ay] = merc(a[0], a[1]);
  const [bx, by] = merc(b[0], b[1]);
  const dx = (bx - ax) * cos, dy = (by - ay) * cos;
  const L = Math.hypot(dx, dy);
  const ux = dx / L, uy = dy / L, nx = -uy, ny = ux; // n : à gauche de A → B
  return {
    L,
    uv(lon, lat) {
      const [mx, my] = merc(lon, lat);
      const x = (mx - ax) * cos, y = (my - ay) * cos;
      return [x * ux + y * uy, x * nx + y * ny];
    },
    merc: (u, v) => [ax + (u * ux + v * nx) / cos, ay + (u * uy + v * ny) / cos],
  };
}

// --- Relief ------------------------------------------------------------------------------
/** Grille d'altitudes couvrant l'emprise (Mercator), interpolée bilinéairement. */
async function chargerRelief(coins: [number, number][], source: SourceAlt): Promise<{ h: (mx: number, my: number) => number; lidar: number }> {
  const xs = coins.map((c) => c[0]), ys = coins.map((c) => c[1]);
  const mx0 = Math.min(...xs), mx1 = Math.max(...xs), my0 = Math.min(...ys), my1 = Math.max(...ys);
  // Zoom le plus fin possible, au plus 64 tuiles.
  let z = source === "rgealti" ? 17 : 18;
  const tuile = (zz: number) => (2 * C) / 2 ** zz;
  const nb = (zz: number) => (Math.floor((mx1 + C) / tuile(zz)) - Math.floor((mx0 + C) / tuile(zz)) + 1) * (Math.floor((C - my0) / tuile(zz)) - Math.floor((C - my1) / tuile(zz)) + 1);
  while (z > 12 && nb(z) > 64) z--;
  const t = tuile(z);
  const x0 = Math.floor((mx0 + C) / t), x1 = Math.floor((mx1 + C) / t);
  const y0 = Math.floor((C - my1) / t), y1 = Math.floor((C - my0) / t);
  const W = (x1 - x0 + 1) * TAILLE_TUILE, H = (y1 - y0 + 1) * TAILLE_TUILE;
  const g = new Float32Array(W * H).fill(NaN);
  let lidar = 0, lues = 0;
  const promesses: Promise<void>[] = [];
  for (let ty = y0; ty <= y1; ty++)
    for (let tx = x0; tx <= x1; tx++)
      promesses.push(
        altitudesMixtes(z, tx, ty, source).then(
          ({ alt, lidar: l }) => {
            lues++;
            lidar += l;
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
  let s = 0, n = 0;
  for (const v of g) if (!Number.isNaN(v)) (s += v), n++;
  if (!n) throw new Error("Altitudes IGN indisponibles");
  const moy = s / n;
  for (let i = 0; i < g.length; i++) if (Number.isNaN(g[i])) g[i] = moy;
  const pxM = t / TAILLE_TUILE;
  const gx0 = -C + x0 * t, gy0 = C - y0 * t;
  const h = (mx: number, my: number) => {
    const fi = Math.max(0, Math.min(W - 1.001, (mx - gx0) / pxM - 0.5));
    const fj = Math.max(0, Math.min(H - 1.001, (gy0 - my) / pxM - 0.5));
    const i = Math.floor(fi), j = Math.floor(fj), u = fi - i, v = fj - j;
    const a = g[j * W + i], b = g[j * W + i + 1], c = g[(j + 1) * W + i], d = g[(j + 1) * W + i + 1];
    return a * (1 - u) * (1 - v) + b * u * (1 - v) + c * (1 - u) * v + d * u * v;
  };
  return { h, lidar: lues ? lidar / lues : 0 };
}

/** Courbes de niveau d'une grille (carrés en marche) : segments [u, v, z] × 2. */
function courbes(grille: Float32Array, nu: number, nv: number, us: number[], vs: number[], pasZ: number): number[] {
  const seg: number[] = [];
  let min = Infinity, max = -Infinity;
  for (const z of grille) (min = Math.min(min, z)), (max = Math.max(max, z));
  for (let niv = Math.ceil(min / pasZ) * pasZ; niv <= max; niv += pasZ) {
    for (let j = 0; j < nv - 1; j++)
      for (let i = 0; i < nu - 1; i++) {
        const c = [grille[j * nu + i], grille[j * nu + i + 1], grille[(j + 1) * nu + i + 1], grille[(j + 1) * nu + i]];
        const p: [number, number][] = [[us[i], vs[j]], [us[i + 1], vs[j]], [us[i + 1], vs[j + 1]], [us[i], vs[j + 1]]];
        const pts: [number, number][] = [];
        for (let k = 0; k < 4; k++) {
          const z0 = c[k], z1 = c[(k + 1) % 4];
          if ((z0 < niv) !== (z1 < niv)) {
            const f = (niv - z0) / (z1 - z0);
            const q0 = p[k], q1 = p[(k + 1) % 4];
            pts.push([q0[0] + f * (q1[0] - q0[0]), q0[1] + f * (q1[1] - q0[1])]);
          }
        }
        if (pts.length >= 2) seg.push(pts[0][0], pts[0][1], niv, pts[1][0], pts[1][1], niv);
        if (pts.length === 4) seg.push(pts[2][0], pts[2][1], niv, pts[3][0], pts[3][1], niv);
      }
  }
  return seg;
}

/** Disque (feuillu) ou triangle (résineux) cerné, pour les arbres en élévation. */
function textureArbre(resineux: boolean): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  g.fillStyle = PAPIER_CSS;
  g.strokeStyle = "#8a8782";
  g.lineWidth = 5;
  g.beginPath();
  if (resineux) {
    g.moveTo(64, 4);
    g.lineTo(118, 124);
    g.lineTo(10, 124);
    g.closePath();
  } else g.arc(64, 64, 59, 0, Math.PI * 2);
  g.fill();
  g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// --- Vue ---------------------------------------------------------------------------------
export async function ouvrirCoupePerspective(d: DonneesCoupePerspective): Promise<void> {
  let a = d.a, b = d.b;
  let profondeur: number = d.profondeur && PROFONDEURS.includes(d.profondeur as (typeof PROFONDEURS)[number]) ? d.profondeur : 100;
  let exag = 1;
  let poche = false;
  let ortho = false;

  const racine = document.createElement("div");
  racine.className = "vm vcp";
  racine.innerHTML = `
    <div class="vm-barre">
      <strong>Coupe perspective · ${d.label.replace(/</g, "&lt;")}</strong>
      <div class="segmented seg-sm" role="group" aria-label="Profondeur vue au-delà du plan" title="Profondeur vue au-delà du plan de coupe">
        ${PROFONDEURS.map((p) => `<button type="button" data-prof="${p}" aria-pressed="${p === profondeur}">${p} m</button>`).join("")}
      </div>
      <div class="segmented seg-sm" role="group" aria-label="Projection">
        <button type="button" data-proj="persp" aria-pressed="true">Perspective</button>
        <button type="button" data-proj="ortho" aria-pressed="false">Élévation</button>
      </div>
      <div class="segmented seg-sm" role="group" aria-label="Exagération du relief">
        <button type="button" data-exag="1" aria-pressed="true">Relief ×1</button>
        <button type="button" data-exag="2" aria-pressed="false">×2</button>
      </div>
      <label class="at-chip" title="Sol et bâtiments coupés remplis (poché)"><input type="checkbox" data-vcp="poche"> Poché</label>
      <button type="button" class="at-lien" data-vcp="inverser" title="Regarder de l'autre côté du plan de coupe">⇄ Autre côté</button>
      <button type="button" class="at-bouton" data-vcp="png">Exporter PNG</button>
      <button type="button" class="at-bouton" data-vcp="fermer">Fermer</button>
    </div>
    <div class="vm-scene"></div>
    <p class="vm-etat">Lecture du relief…</p>`;
  document.body.appendChild(racine);
  const scene3 = racine.querySelector<HTMLElement>(".vm-scene")!;
  const etat = racine.querySelector<HTMLElement>(".vm-etat")!;

  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  renderer.localClippingEnabled = true;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  scene3.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(PAPIER);
  const groupe = new THREE.Group();
  scene.add(groupe);

  const persp = new THREE.PerspectiveCamera(30, 1, 0.5, 20_000);
  const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, -20_000, 20_000);
  const ctlP = new OrbitControls(persp, renderer.domElement);
  const ctlO = new OrbitControls(orthoCam, renderer.domElement);
  ctlO.enableRotate = false;
  ctlO.enabled = false;
  ctlP.maxPolarAngle = Math.PI * 0.55;

  // Épaisseurs des traits en pixels CSS (re-calées à l'export haute définition).
  const traits: { m: LineMaterial; px: number }[] = [];
  const trait = (couleur: number, px: number, opacite = 1, plans: THREE.Plane[] = []): LineMaterial => {
    const m = new LineMaterial({ color: couleur, linewidth: px, transparent: opacite < 1, opacity: opacite });
    m.clippingPlanes = plans;
    m.fog = true;
    traits.push({ m, px });
    return m;
  };
  const caler = () => {
    const pr = renderer.getPixelRatio();
    const s = new THREE.Vector2();
    renderer.getDrawingBufferSize(s);
    for (const t of traits) {
      t.m.resolution.copy(s);
      t.m.linewidth = t.px * pr;
    }
  };

  let rendreDemande = 0;
  const rendre = () => {
    if (rendreDemande) return;
    rendreDemande = requestAnimationFrame(() => {
      rendreDemande = 0;
      renderer.render(scene, ortho ? orthoCam : persp);
    });
  };
  ctlP.addEventListener("change", rendre);
  ctlO.addEventListener("change", rendre);

  let L = 1, yHaut = 1, yBas = 0;
  const taille = () => {
    const w = scene3.clientWidth, h = scene3.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h);
    persp.aspect = w / h;
    persp.updateProjectionMatrix();
    const k = Math.max((L * 0.56 * h) / w, (yHaut - yBas) * 0.6);
    orthoCam.left = -k * (w / h);
    orthoCam.right = k * (w / h);
    orthoCam.top = k;
    orthoCam.bottom = -k;
    orthoCam.updateProjectionMatrix();
    caler();
    rendre();
  };
  const ro = new ResizeObserver(taille);
  ro.observe(scene3);

  /** Cadrage de départ : le plan de coupe de face, un peu au-dessus. */
  function cadrer(): void {
    const w = scene3.clientWidth || 1, h = scene3.clientHeight || 1;
    const vfov = (persp.fov * Math.PI) / 180;
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * (w / h));
    const dist = (L * 0.56) / Math.tan(hfov / 2);
    const yMil = (yHaut + yBas) / 2;
    const cible = new THREE.Vector3(L / 2, yMil, -profondeur * 0.15);
    persp.position.set(L / 2, yMil + dist * Math.tan((14 * Math.PI) / 180), dist);
    ctlP.target.copy(cible);
    ctlP.update();
    orthoCam.position.set(L / 2, yMil, dist);
    orthoCam.zoom = 1;
    ctlO.target.set(L / 2, yMil, 0);
    ctlO.update();
    scene.fog = new THREE.Fog(PAPIER, dist + profondeur * 0.35, dist + profondeur * 2.2);
    taille();
  }

  function vider(): void {
    groupe.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else mat?.dispose();
    });
    groupe.clear();
    traits.length = 0;
  }

  const textures = { feuillu: textureArbre(false), resineux: textureArbre(true) };
  let relief: { h: (mx: number, my: number) => number; lidar: number } | null = null;
  let cleRelief = "";

  async function construire(): Promise<void> {
    const R = repere(a, b);
    L = R.L;
    const P = profondeur;
    const marge = 8;
    const cle = `${a}|${b}|${P}|${d.source}`;
    if (cle !== cleRelief) {
      etat.textContent = "Lecture du relief…";
      const coins: [number, number][] = [R.merc(-marge, -marge), R.merc(L + marge, -marge), R.merc(-marge, P + marge), R.merc(L + marge, P + marge)];
      relief = await chargerRelief(coins, d.source);
      cleRelief = cle;
    }
    const rel = relief!;
    const hUV = (u: number, v: number) => {
      const [mx, my] = R.merc(u, v);
      return rel.h(mx, my);
    };
    vider();

    // Grille du terrain (au plus ~150 000 sommets).
    const s = Math.max(0.5, Math.sqrt((L * P) / 150_000));
    const nu = Math.max(2, Math.ceil(L / s) + 1), nv = Math.max(2, Math.ceil(P / s) + 1);
    const us = Array.from({ length: nu }, (_, i) => (L * i) / (nu - 1));
    const vs = Array.from({ length: nv }, (_, j) => (P * j) / (nv - 1));
    const grille = new Float32Array(nu * nv);
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) grille[j * nu + i] = hUV(us[i], vs[j]);
    // Profil fin le long du plan (v = 0).
    const ps = Math.max(0.25, Math.min(s / 2, L / 3000));
    const np = Math.ceil(L / ps) + 1;
    const profil = Array.from({ length: np }, (_, i) => {
      const u = Math.min(L, i * ps);
      return { u, z: hUV(u, 0) };
    });
    let zMin = Infinity, zMax = -Infinity;
    for (const z of grille) (zMin = Math.min(zMin, z)), (zMax = Math.max(zMax, z));
    for (const p of profil) (zMin = Math.min(zMin, p.z)), (zMax = Math.max(zMax, p.z));
    const z0 = zMin;
    const Y = (z: number) => (z - z0) * exag;

    // Plans de découpe : rien devant le plan de coupe, rien hors de l'emprise.
    const plans = [
      new THREE.Plane(new THREE.Vector3(0, 0, -1), 0), // v ≥ 0
      new THREE.Plane(new THREE.Vector3(0, 0, 1), P), // v ≤ P
      new THREE.Plane(new THREE.Vector3(1, 0, 0), 0), // u ≥ 0
      new THREE.Plane(new THREE.Vector3(-1, 0, 0), L), // u ≤ L
    ];
    const face = (couleur = PAPIER) =>
      new THREE.MeshBasicMaterial({ color: couleur, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, clippingPlanes: plans });

    // Terrain.
    {
      const pos = new Float32Array(nu * nv * 3);
      for (let j = 0; j < nv; j++)
        for (let i = 0; i < nu; i++) {
          const k = (j * nu + i) * 3;
          pos[k] = us[i];
          pos[k + 1] = Y(grille[j * nu + i]);
          pos[k + 2] = -vs[j];
        }
      const idx: number[] = [];
      for (let j = 0; j < nv - 1; j++)
        for (let i = 0; i < nu - 1; i++) {
          const q = j * nu + i;
          idx.push(q, q + nu, q + 1, q + 1, q + nu, q + nu + 1);
        }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      g.setIndex(idx);
      groupe.add(new THREE.Mesh(g, face()));
      // Courbes de niveau, fines et claires.
      const amp = zMax - zMin;
      const pasZ = amp < 15 ? 0.5 : amp < 40 ? 1 : amp < 120 ? 2 : 5;
      const seg = courbes(grille, nu, nv, us, vs, pasZ);
      if (seg.length) {
        const p3: number[] = [];
        for (let k = 0; k < seg.length; k += 3) p3.push(seg[k], Y(seg[k + 2]) + 0.05, -seg[k + 1]);
        const lg = new LineSegmentsGeometry().setPositions(p3);
        groupe.add(new LineSegments2(lg, trait(0x9d9991, 0.7, 1, plans)));
      }
    }

    // Bâti : extrudé depuis le point bas de son emprise ; coupé par le plan.
    const coupes: { d0: number; d1: number; pied: number; h: number }[] = [];
    {
      const geoms: THREE.BufferGeometry[] = [];
      for (const f of d.bati?.features ?? []) {
        if (f.geometry?.type !== "Polygon") continue;
        const anneau = f.geometry.coordinates[0].map(([lon, lat]) => R.uv(lon, lat));
        if (anneau.length < 4) continue;
        const umin = Math.min(...anneau.map((p) => p[0])), umax = Math.max(...anneau.map((p) => p[0]));
        const vmin = Math.min(...anneau.map((p) => p[1])), vmax = Math.max(...anneau.map((p) => p[1]));
        if (umax < 0 || umin > L || vmax < 0 || vmin > P) continue;
        const h = Math.max(2.5, Number(f.properties?.h) || 0);
        const dedans = anneau.filter(([u, v]) => u >= -marge && u <= L + marge && v >= -marge && v <= P + marge);
        const pied = Math.min(...(dedans.length ? dedans : anneau).map(([u, v]) => hUV(u, v)));
        const shape = new THREE.Shape(anneau.map(([u, v]) => new THREE.Vector2(u, v)));
        const g = new THREE.ExtrudeGeometry(shape, { depth: h * exag, bevelEnabled: false });
        // (u, v, e) → (X = u, Y = e, Z = −v)
        g.rotateX(-Math.PI / 2);
        g.translate(0, Y(pied), 0);
        geoms.push(g);
        // Traversées du plan v = 0.
        if (vmin < 0 && vmax > 0) {
          const ts: number[] = [];
          for (let i = 0, j = anneau.length - 1; i < anneau.length; j = i++) {
            const [pu, pv] = anneau[j], [qu, qv] = anneau[i];
            if (pv < 0 !== qv < 0) ts.push(pu + ((0 - pv) * (qu - pu)) / (qv - pv));
          }
          ts.sort((x, y) => x - y);
          for (let k = 0; k + 1 < ts.length; k += 2) {
            const d0 = Math.max(0, ts[k]), d1 = Math.min(L, ts[k + 1]);
            if (d1 - d0 > 0.2) coupes.push({ d0, d1, pied, h });
          }
        }
      }
      if (geoms.length) {
        const fusion = fusionner(geoms);
        groupe.add(new THREE.Mesh(fusion, face()));
        const aretes = new THREE.EdgesGeometry(fusion, 20);
        const lg = new LineSegmentsGeometry().fromEdgesGeometry(aretes);
        aretes.dispose();
        groupe.add(new LineSegments2(lg, trait(0x5c5a56, 0.9, 1, plans)));
      }
    }
    coupes.sort((x, y) => x.d0 - y.d0);

    // Arbres : tronc et houppier en élévation (disque, triangle pour les résineux).
    {
      const troncs: number[] = [];
      for (const t of d.arbres) {
        const [u, v] = R.uv(t.lon, t.lat);
        const r = (t.couronne ?? D_HOUPPIER) / 2;
        if (u < 0 || u > L || v < -r || v > P) continue;
        const h = Math.max(3, t.hauteur ?? H_ARBRE);
        const sol = Y(hUV(u, Math.max(0, v)));
        const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: t.resineux ? textures.resineux : textures.feuillu, alphaTest: 0.5 }));
        const hh = t.resineux ? h * 0.8 : 2 * r;
        sp.scale.set(2 * r, hh * (t.resineux ? exag : 1), 1);
        const yc = sol + (h - hh / 2) * exag;
        sp.position.set(u, yc, -v);
        groupe.add(sp);
        troncs.push(u, sol, -v, u, yc - (hh / 2) * (t.resineux ? exag : 1), -v);
      }
      if (troncs.length) groupe.add(new LineSegments2(new LineSegmentsGeometry().setPositions(troncs), trait(0x8a8782, 0.8)));
    }

    // Plan de coupe : remplissages (masquent l'intérieur coupé) et trait épais.
    const base = Y(zMin) - Math.max(4, (zMax - zMin) * exag * 0.2);
    const devant = 0.02; // un rien devant le plan, pour couvrir les faces coupées
    {
      const contour = [new THREE.Vector2(0, base), ...profil.map((p) => new THREE.Vector2(p.u, Y(p.z))), new THREE.Vector2(L, base)];
      const sol = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape(contour)), new THREE.MeshBasicMaterial({ color: poche ? 0xd9d4ca : PAPIER, side: THREE.DoubleSide }));
      sol.position.z = devant;
      groupe.add(sol);
      // Trait de coupe : le sol, avec le contour des bâtiments coupés.
      const pts: number[] = [];
      const zEn = (u: number) => {
        const i = Math.min(np - 2, Math.floor(u / ps));
        const f = Math.max(0, Math.min(1, (u - profil[i].u) / (profil[i + 1].u - profil[i].u || 1)));
        return profil[i].z * (1 - f) + profil[i + 1].z * f;
      };
      // Bâtiments coupés : du sol coupé jusqu'au toit.
      for (const c of coupes) {
        const haut = Y(c.pied) + c.h * exag;
        const bord = [new THREE.Vector2(c.d0, haut), new THREE.Vector2(c.d1, haut)];
        const n = Math.max(2, Math.ceil((c.d1 - c.d0) / ps));
        for (let k = n; k >= 0; k--) {
          const u = c.d0 + ((c.d1 - c.d0) * k) / n;
          bord.push(new THREE.Vector2(u, Math.min(haut, Y(zEn(u)))));
        }
        const r = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape(bord)), new THREE.MeshBasicMaterial({ color: poche ? 0x3a3a3c : PAPIER, side: THREE.DoubleSide }));
        r.position.z = devant * 2;
        groupe.add(r);
      }
      // Enveloppe haute : le sol, ou le toit des bâtiments coupés (qui peuvent se toucher).
      const z3 = devant * 3;
      const dessus = (u: number, cote: -1 | 1): number => {
        const e = cote * 1e-6;
        let y = Y(zEn(u));
        for (const c of coupes) if (u + e > c.d0 && u + e < c.d1) y = Math.max(y, Y(c.pied) + c.h * exag);
        return y;
      };
      const abscisses = [...new Set([...profil.map((p) => p.u), ...coupes.flatMap((c) => [c.d0, c.d1])])].sort((x, y) => x - y);
      for (const u of abscisses) {
        const g = dessus(u, -1), dr = dessus(u, 1);
        if (u > 0) pts.push(u, g, z3);
        if (u === 0 || Math.abs(dr - g) > 1e-3) pts.push(u, dr, z3);
      }
      const lg = new LineGeometry().setPositions(pts);
      const ligne = new Line2(lg, trait(ENCRE, 2.6));
      ligne.computeLineDistances();
      groupe.add(ligne);
    }

    yBas = Y(zMin);
    yHaut = Y(zMax) + Math.max(10, ...coupes.map((c) => c.h)) * exag;
    caler();
    const nbBati = (d.bati?.features.length ?? 0) > 0;
    etat.textContent =
      `Relief : ${d.source === "rgealti" ? LIBELLES_ALT.rgealti : rel.lidar > 0.995 ? LIBELLES_ALT.lidar : rel.lidar > 0.005 ? "LiDAR HD complété par le RGE ALTI®" : "RGE ALTI® (LiDAR HD pas encore publié ici)"}` +
      ` · courbes tous les ${(zMax - zMin < 15 ? 0.5 : zMax - zMin < 40 ? 1 : zMax - zMin < 120 ? 2 : 5).toLocaleString("fr-FR")} m` +
      ` · ${nbBati ? `bâti BD TOPO® (toits plats, périmètre d'analyse seulement), ${coupes.length} coupé${coupes.length > 1 ? "s" : ""}` : "bâti non chargé (activez la couche Bâtiments)"}` +
      `${d.arbres.length ? " · arbres de l'atelier" : ""} · glisser pour tourner, molette pour zoomer · Échap pour fermer.`;
  }

  async function reconstruire(recadrer: boolean): Promise<void> {
    try {
      await construire();
      if (recadrer) cadrer();
      else rendre();
    } catch (e) {
      etat.textContent = `Coupe perspective impossible : ${(e as Error).message}.`;
    }
  }

  const fermer = () => {
    if (rendreDemande) cancelAnimationFrame(rendreDemande);
    ro.disconnect();
    ctlP.dispose();
    ctlO.dispose();
    vider();
    textures.feuillu.dispose();
    textures.resineux.dispose();
    renderer.dispose();
    racine.remove();
    document.removeEventListener("keydown", echap);
  };
  const echap = (e: KeyboardEvent) => e.key === "Escape" && fermer();
  document.addEventListener("keydown", echap);
  racine.querySelector('[data-vcp="fermer"]')!.addEventListener("click", fermer);
  const groupeBoutons = (attr: string, f: (v: string) => void) =>
    racine.querySelectorAll<HTMLButtonElement>(`[${attr}]`).forEach((bt) =>
      bt.addEventListener("click", () => {
        racine.querySelectorAll(`[${attr}]`).forEach((x) => x.setAttribute("aria-pressed", String(x === bt)));
        f(bt.getAttribute(attr)!);
      }),
    );
  groupeBoutons("data-prof", (v) => ((profondeur = Number(v)), void reconstruire(true)));
  groupeBoutons("data-exag", (v) => ((exag = Number(v)), void reconstruire(true)));
  groupeBoutons("data-proj", (v) => {
    ortho = v === "ortho";
    ctlP.enabled = !ortho;
    ctlO.enabled = ortho;
    rendre();
  });
  racine.querySelector<HTMLInputElement>('[data-vcp="poche"]')!.addEventListener("change", (ev) => {
    poche = (ev.target as HTMLInputElement).checked;
    void reconstruire(false);
  });
  racine.querySelector('[data-vcp="inverser"]')!.addEventListener("click", () => {
    [a, b] = [b, a];
    cleRelief = "";
    void reconstruire(true);
  });
  racine.querySelector('[data-vcp="png"]')!.addEventListener("click", () => {
    // Image 2 × l'écran, traits à la même épaisseur apparente.
    const w = scene3.clientWidth, h = scene3.clientHeight;
    const pr = renderer.getPixelRatio();
    renderer.setPixelRatio(Math.max(2, pr) * 2);
    renderer.setSize(w, h, false);
    caler();
    renderer.render(scene, ortho ? orthoCam : persp);
    renderer.domElement.toBlob((blob) => {
      renderer.setPixelRatio(pr);
      taille();
      if (!blob) return;
      const lien = document.createElement("a");
      lien.href = URL.createObjectURL(blob);
      lien.download = `coupe-perspective-${new Date().toISOString().slice(0, 10)}.png`;
      lien.click();
      setTimeout(() => URL.revokeObjectURL(lien.href), 3000);
    }, "image/png");
  });

  taille();
  await reconstruire(true);
}

/** Fusion de géométries en une seule (une matière, un appel de dessin). */
function fusionner(geoms: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const pos: number[] = [];
  for (const g0 of geoms) {
    const g = g0.index ? g0.toNonIndexed() : g0;
    const p = g.attributes.position.array;
    for (let i = 0; i < p.length; i++) pos.push(p[i]);
    if (g !== g0) g.dispose();
    g0.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  return out;
}
