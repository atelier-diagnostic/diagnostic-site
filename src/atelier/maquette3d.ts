// Maquette du projet importée dans l'atelier (OBJ, GLB, glTF à données intégrées),
// posée dans le même repère que le bâti LiDAR et les arbres (three.js).
//
// Un OBJ ou un GLB ne dit pas où il se trouve : on donne un point d'insertion,
// une rotation, l'unité et l'axe vertical. Exception : une maquette exportée en
// coordonnées Lambert-93 (fréquent depuis Revit, Archicad, AutoCAD) est
// reconnue et posée à sa place.
//
// Le fichier ne quitte pas le navigateur : il est gardé dans IndexedDB.

import * as THREE from "three";
import maplibregl from "maplibre-gl";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { depuisL93 } from "./lambert93";
import { COULEUR_CONTOUR_3D } from "./contours3d";

export type FormatMaquette = "glb" | "gltf" | "obj";

export interface ReglagesMaquette {
  /** Point d'insertion : centre de l'emprise de la maquette (ou son origine, voir `origine`). */
  lon: number;
  lat: number;
  /** Degrés, sens horaire vu de dessus. */
  rotation: number;
  /** Mètres par unité du fichier. */
  unite: number;
  /** Axe vertical du fichier. */
  axe: "y" | "z";
  /** Décalage vertical (m) au-dessus du sol au point d'insertion. */
  decalage: number;
  /** Teinte neutre (grège) ou matériaux du fichier. */
  neutre: boolean;
  /** Bâti existant masqué sous l'emprise de la maquette (vrai par défaut). */
  masquer?: boolean;
}

export interface MaquetteStockee {
  nom: string;
  format: FormatMaquette;
  fichier: Blob;
  reglages: ReglagesMaquette;
  /** Placement tiré des coordonnées du fichier. */
  georef?: "Lambert-93";
}

/** Une maquette lue : objet three.js ramené près de l'origine, et décalage retiré (unités du fichier, axes du fichier). */
export interface MaquetteLue {
  objet: THREE.Object3D;
  /** Décalage retiré des coordonnées d'un OBJ (évite la perte de précision des grandes coordonnées). */
  decalageFichier: [number, number, number];
  triangles: number;
  materiaux: boolean;
  /** Boîte englobante dans les axes et unités du fichier (après recentrage), calculée à la lecture. */
  boite: THREE.Box3;
}

export const NEUTRE_MAQUETTE = 0xf3f0ea;
export const UNITES: { m: number; libelle: string }[] = [
  { m: 1, libelle: "mètre" },
  { m: 0.01, libelle: "centimètre" },
  { m: 0.001, libelle: "millimètre" },
  { m: 0.3048, libelle: "pied" },
  { m: 0.0254, libelle: "pouce" },
];

export function formatDe(nom: string): FormatMaquette | null {
  const m = /\.(glb|gltf|obj)$/i.exec(nom);
  return m ? (m[1].toLowerCase() as FormatMaquette) : null;
}

/**
 * OBJ : les coordonnées sont lues en double précision et recentrées avant
 * l'analyse (three.js les range en simple précision : en Lambert-93, à 6 millions
 * de mètres, on perdrait le demi-mètre).
 */
function recentrerObj(texte: string): { texte: string; decalage: [number, number, number] } {
  const re = /^v\s+(\S+)\s+(\S+)\s+(\S+)/gm;
  let n = 0;
  const s = [0, 0, 0];
  let m: RegExpExecArray | null;
  while ((m = re.exec(texte)) && n < 2000) {
    s[0] += +m[1];
    s[1] += +m[2];
    s[2] += +m[3];
    n++;
  }
  if (!n) return { texte, decalage: [0, 0, 0] };
  const d = s.map((v) => Math.round(v / n)) as [number, number, number];
  if (Math.max(...d.map(Math.abs)) < 10_000) return { texte, decalage: [0, 0, 0] };
  const out = texte.replace(/^v(\s+)(\S+)\s+(\S+)\s+(\S+)/gm, (_t, sp, x, y, z) => `v${sp}${+x - d[0]} ${+y - d[1]} ${+z - d[2]}`);
  return { texte: out, decalage: d };
}

export async function lireMaquette(fichier: Blob, format: FormatMaquette): Promise<MaquetteLue> {
  let objet: THREE.Object3D;
  let decalageFichier: [number, number, number] = [0, 0, 0];
  let materiaux = true;
  if (format === "obj") {
    const r = recentrerObj(await fichier.text());
    decalageFichier = r.decalage;
    objet = new OBJLoader().parse(r.texte);
    materiaux = false; // le .mtl n'est pas lu
  } else {
    const donnees = format === "glb" ? await fichier.arrayBuffer() : await fichier.text();
    const gltf = await new Promise<{ scene: THREE.Object3D }>((ok, ko) => new GLTFLoader().parse(donnees, "", ok, ko));
    objet = gltf.scene;
  }
  objet.updateMatrixWorld(true);
  let triangles = 0;
  objet.traverse((o) => {
    const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    if (!(o as THREE.Mesh).isMesh || !g) return;
    triangles += (g.index ? g.index.count : g.attributes.position.count) / 3;
  });
  if (!triangles) throw new Error("Aucune surface dans ce fichier");
  const boite = new THREE.Box3().setFromObject(objet, true);
  return { objet, decalageFichier, triangles: Math.round(triangles), materiaux, boite };
}

/** Matrice des axes du fichier vers le repère local (x est, y haut, z sud). */
function matriceAxes(axe: "y" | "z"): THREE.Matrix4 {
  // Y vertical (glTF, la plupart des OBJ) : X est, Y haut, Z sud → identité.
  // Z vertical (Rhino, Revit, SketchUp sans échange) : X est, Y nord, Z haut → x = X, y = Z, z = −Y.
  return axe === "y" ? new THREE.Matrix4() : new THREE.Matrix4().makeRotationX(-Math.PI / 2);
}

/** Boîte de la maquette dans le repère local, à l'échelle, avant rotation. */
export function boiteLocale(l: MaquetteLue, axe: "y" | "z", unite: number): THREE.Box3 {
  const m = new THREE.Matrix4().makeScale(unite, unite, unite).multiply(matriceAxes(axe));
  return l.boite.clone().applyMatrix4(m);
}

/** Unité probable : celle qui donne une maquette de 3 à 1 500 m. */
export function uniteProbable(l: MaquetteLue, axe: "y" | "z"): number {
  const s = boiteLocale(l, axe, 1).getSize(new THREE.Vector3());
  const e = Math.max(s.x, s.y, s.z);
  for (const u of [1, 0.01, 0.001]) if (e * u >= 3 && e * u <= 1500) return u;
  return e > 1500 ? 0.001 : 1;
}

/** Axe vertical probable : Y pour le glTF (norme) ; pour l'OBJ, d'après les grandes coordonnées ou les proportions. */
export function axeProbable(l: MaquetteLue, format: FormatMaquette): "y" | "z" {
  // Coordonnées Lambert-93 : le nord (~6 à 7 millions) est sur Y (Z vertical) ou sur −Z (Y vertical).
  if (Math.abs(l.decalageFichier[1]) > 1_000_000) return "z";
  if (Math.abs(l.decalageFichier[2]) > 1_000_000) return "y";
  if (format !== "obj") return "y";
  // Sans indice, Y vertical (SketchUp, Blender, la plupart des exports OBJ) ; Z seulement
  // si l'étendue sur Z est nettement la plus faible (maquette Z vertical, plus large que haute).
  const s = l.boite.getSize(new THREE.Vector3());
  return s.z < 0.5 * Math.min(s.x, s.y) ? "z" : "y";
}

/**
 * Maquette exportée en Lambert-93 (en mètres) : centre de l'emprise et rotation
 * du nord du quadrillage (convergence des méridiens).
 */
export function placementLambert93(
  l: MaquetteLue,
  axe: "y" | "z",
  unite: number,
  pres: { lon: number; lat: number },
): { lon: number; lat: number; rotation: number } | null {
  if (unite !== 1) return null;
  const c = l.boite.getCenter(new THREE.Vector3());
  const d = l.decalageFichier;
  const X = c.x + d[0];
  const Y = axe === "z" ? c.y + d[1] : -(c.z + d[2]);
  if (!(X > -500_000 && X < 2_000_000 && Y > 5_500_000 && Y < 7_500_000)) return null;
  const [lat, lon] = depuisL93(X, Y);
  const [lat2, lon2] = depuisL93(X, Y + 100);
  const r = Math.PI / 180;
  const dKm = Math.hypot((lon - pres.lon) * Math.cos(lat * r), lat - pres.lat) * 111.2;
  if (dKm > 50) return null;
  // Cap du nord du quadrillage, en degrés depuis le nord vrai, sens horaire.
  const rotation = Math.atan2((lon2 - lon) * Math.cos(lat * r), lat2 - lat) / r;
  return { lon, lat, rotation };
}

// --- Couche three.js -------------------------------------------------------------------

export interface CoucheMaquette3D extends maplibregl.CustomLayerInterface {
  setMaquette(l: MaquetteLue | null, r: ReglagesMaquette | null): void;
  setReglages(r: ReglagesMaquette): void;
  setSol(sol: ((lon: number, lat: number) => number | null) | null): void;
  setOpacite(o: number): void;
  setSoleil(s: { azimut: number; hauteur: number; couleur: number; intensite: number } | null): void;
  /** Dimensions au sol et hauteur (m), après unité et axe. */
  dimensions(): { l: number; p: number; h: number } | null;
  /** Emprise au sol de la maquette placée : enveloppe convexe [lon, lat] des sommets. */
  empreinte(): [number, number][] | null;
}

/** Enveloppe convexe (chaîne monotone d'Andrew), points [x, y]. */
function enveloppe(pts: [number, number][]): [number, number][] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const croix = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const bas: [number, number][] = [], haut: [number, number][] = [];
  for (const q of p) {
    while (bas.length >= 2 && croix(bas[bas.length - 2], bas[bas.length - 1], q) <= 0) bas.pop();
    bas.push(q);
  }
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (haut.length >= 2 && croix(haut[haut.length - 2], haut[haut.length - 1], q) <= 0) haut.pop();
    haut.push(q);
  }
  return bas.slice(0, -1).concat(haut.slice(0, -1));
}

const MAX_TRIANGLES_ARETES = 400_000;

export function creerCoucheMaquette3D(id: string): CoucheMaquette3D {
  let map: maplibregl.Map | null = null;
  let renderer: THREE.WebGLRenderer | null = null;
  const scene = new THREE.Scene();
  const camera = new THREE.Camera();
  const ciel = new THREE.HemisphereLight(0xf2f0ea, 0x9c968a, 1.05);
  const soleil = new THREE.DirectionalLight(0xfff4e0, 1.2);
  soleil.position.set(-60, 120, 80);
  scene.add(ciel, soleil);
  const matNeutre = new THREE.MeshStandardMaterial({ color: NEUTRE_MAQUETTE, roughness: 0.95, side: THREE.DoubleSide, flatShading: true });
  const matAretes = new THREE.LineBasicMaterial({ color: COULEUR_CONTOUR_3D, transparent: true, opacity: 0.9 });
  matAretes.depthFunc = THREE.LessEqualDepth;
  /** Pivot : rotation et position ; enfant : axes, unité, recentrage. */
  const pivot = new THREE.Group();
  const cadre = new THREE.Group();
  pivot.add(cadre);
  scene.add(pivot);
  let lue: MaquetteLue | null = null;
  let regl: ReglagesMaquette | null = null;
  const originaux = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
  let aretes: THREE.LineSegments[] = [];
  let sol: ((lon: number, lat: number) => number | null) | null = null;
  let opacite = 1;
  let origine = maplibregl.MercatorCoordinate.fromLngLat([0, 0], 0);
  let echelle = 1;

  function viderAretes(): void {
    for (const a of aretes) {
      a.parent?.remove(a);
      a.geometry.dispose();
    }
    aretes = [];
  }

  function construireAretes(): void {
    viderAretes();
    if (!lue || lue.triangles > MAX_TRIANGLES_ARETES) return;
    lue.objet.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || !mesh.geometry) return;
      const l = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 30), matAretes);
      l.raycast = () => {};
      mesh.add(l);
      aretes.push(l);
    });
  }

  function materiaux(): void {
    if (!lue || !regl) return;
    const transparent = opacite < 0.99;
    lue.objet.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      if (!originaux.has(mesh)) originaux.set(mesh, mesh.material);
      const orig = originaux.get(mesh)!;
      const liste = (regl!.neutre || !lue!.materiaux ? [matNeutre] : Array.isArray(orig) ? orig : [orig]) as THREE.Material[];
      for (const m of liste) {
        if (m.userData.opaciteFichier === undefined) {
          m.userData.opaciteFichier = m.opacity;
          m.userData.transparentFichier = m.transparent;
        }
        m.transparent = transparent || m.userData.transparentFichier;
        m.opacity = m.userData.opaciteFichier * opacite;
        m.depthWrite = !transparent;
        m.side = THREE.DoubleSide;
        m.needsUpdate = true;
      }
      mesh.material = regl!.neutre || !lue!.materiaux ? matNeutre : orig;
    });
    matAretes.opacity = 0.9 * opacite;
  }

  function placer(): void {
    if (!lue || !regl) return;
    // Cadre : axes du fichier, unité, puis recentrage (emprise centrée, pied à 0).
    cadre.matrixAutoUpdate = false;
    const axes = new THREE.Matrix4().makeScale(regl.unite, regl.unite, regl.unite).multiply(matriceAxes(regl.axe));
    const b = boiteLocale(lue, regl.axe, regl.unite);
    const c = b.getCenter(new THREE.Vector3());
    cadre.matrix.copy(new THREE.Matrix4().makeTranslation(-c.x, -b.min.y, -c.z).multiply(axes));
    cadre.matrixWorldNeedsUpdate = true;
    // Pivot : rotation (sens horaire vu de dessus = rotation négative autour de y) et hauteur.
    origine = maplibregl.MercatorCoordinate.fromLngLat([regl.lon, regl.lat], 0);
    echelle = origine.meterInMercatorCoordinateUnits();
    pivot.rotation.set(0, (-regl.rotation * Math.PI) / 180, 0);
    pivot.position.set(0, (sol?.(regl.lon, regl.lat) ?? 0) + regl.decalage, 0);
    pivot.updateMatrixWorld(true);
  }

  const couche: CoucheMaquette3D = {
    id,
    type: "custom",
    renderingMode: "3d",
    onAdd(m, gl) {
      map = m;
      renderer = new THREE.WebGLRenderer({ canvas: m.getCanvas(), context: gl as WebGLRenderingContext, antialias: true });
      renderer.autoClear = false;
    },
    render(_gl, args) {
      if (!renderer || !lue) return;
      const modele = new THREE.Matrix4()
        .makeTranslation(origine.x, origine.y, origine.z)
        .scale(new THREE.Vector3(echelle, -echelle, echelle))
        .multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2));
      camera.projectionMatrix = new THREE.Matrix4().fromArray(args.defaultProjectionData.mainMatrix as unknown as number[]).multiply(modele);
      renderer.resetState();
      const glc = renderer.getContext();
      renderer.setViewport(0, 0, glc.drawingBufferWidth, glc.drawingBufferHeight);
      renderer.render(scene, camera);
    },
    onRemove() {
      renderer?.dispose();
      renderer = null;
    },
    setMaquette(l, r) {
      if (lue) {
        cadre.remove(lue.objet);
        viderAretes();
        originaux.clear();
      }
      lue = l;
      regl = r;
      if (lue) {
        cadre.add(lue.objet);
        construireAretes();
        materiaux();
        placer();
      }
      map?.triggerRepaint();
    },
    setReglages(r) {
      const neutreAvant = regl?.neutre;
      regl = r;
      if (neutreAvant !== r.neutre) materiaux();
      placer();
      map?.triggerRepaint();
    },
    setSol(f) {
      sol = f;
      placer();
      map?.triggerRepaint();
    },
    setOpacite(o) {
      opacite = o;
      materiaux();
      map?.triggerRepaint();
    },
    setSoleil(s) {
      if (!s) {
        soleil.position.set(-60, 120, 80);
        soleil.color.setHex(0xfff4e0);
        soleil.intensity = 1.2;
        ciel.intensity = 1.05;
      } else if (s.hauteur <= 0) {
        soleil.intensity = 0;
        ciel.intensity = 0.65;
      } else {
        const az = (s.azimut * Math.PI) / 180, el = (s.hauteur * Math.PI) / 180;
        soleil.position.set(Math.sin(az) * Math.cos(el) * 100, Math.sin(el) * 100, -Math.cos(az) * Math.cos(el) * 100);
        soleil.color.setHex(s.couleur);
        soleil.intensity = 0.5 + 0.8 * s.intensite;
        ciel.intensity = 0.85 + 0.35 * s.intensite;
      }
      map?.triggerRepaint();
    },
    empreinte() {
      if (!lue || !regl) return null;
      placer();
      cadre.updateMatrixWorld(true);
      // Sommets au sol, dans le repère local (x est, z sud), échantillonnés.
      const pts: [number, number][] = [];
      const v = new THREE.Vector3();
      lue.objet.traverse((o) => {
        const mesh = o as THREE.Mesh;
        const pos = mesh.isMesh ? (mesh.geometry?.attributes.position as THREE.BufferAttribute | undefined) : undefined;
        if (!pos) return;
        const pas = Math.max(1, Math.floor(pos.count / 20_000));
        for (let i = 0; i < pos.count; i += pas) {
          v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
          pts.push([v.x, v.z]);
        }
      });
      if (pts.length < 3) return null;
      return enveloppe(pts).map(([x, z]) => {
        const ll = new maplibregl.MercatorCoordinate(origine.x + x * echelle, origine.y + z * echelle, 0).toLngLat();
        return [ll.lng, ll.lat] as [number, number];
      });
    },
    dimensions() {
      if (!lue || !regl) return null;
      const s = boiteLocale(lue, regl.axe, regl.unite).getSize(new THREE.Vector3());
      return { l: s.x, p: s.z, h: s.y };
    },
  };
  return couche;
}

// --- Stockage ---------------------------------------------------------------------------
const BASE = "diagnostic-site-maquettes";
const MAGASIN = "maquettes";
const CLE = "courante";

function ouvrir(): Promise<IDBDatabase> {
  return new Promise((ok, ko) => {
    const req = indexedDB.open(BASE, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(MAGASIN)) req.result.createObjectStore(MAGASIN);
    };
    req.onsuccess = () => ok(req.result);
    req.onerror = () => ko(req.error);
  });
}

async function operation<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await ouvrir();
  try {
    return await new Promise<T>((ok, ko) => {
      const tx = db.transaction(MAGASIN, mode);
      const req = f(tx.objectStore(MAGASIN));
      tx.oncomplete = () => ok(req.result as T);
      tx.onerror = () => ko(tx.error);
      tx.onabort = () => ko(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function lireMaquetteStockee(): Promise<MaquetteStockee | null> {
  try {
    return (await operation<MaquetteStockee | undefined>("readonly", (s) => s.get(CLE))) ?? null;
  } catch {
    return null;
  }
}

export async function ecrireMaquette(m: MaquetteStockee): Promise<boolean> {
  try {
    await operation("readwrite", (s) => s.put(m, CLE));
    return true;
  } catch {
    return false;
  }
}

export async function effacerMaquette(): Promise<void> {
  try {
    await operation("readwrite", (s) => s.delete(CLE));
  } catch {
    /* rien */
  }
}
