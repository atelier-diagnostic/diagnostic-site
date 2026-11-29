// Arbres en volume dans la vue 3D de l'atelier, dessinés par three.js dans
// une couche personnalisée MapLibre (même tampon de profondeur que les
// bâtiments : un arbre derrière un immeuble est bien masqué).
//
// Esthétique reprise de l'héliodon historique : tronc fin, houppier facetté
// (icosaèdre ou dodécaèdre), tailles, rotations et verts variés. La variation
// est déterministe (tirée de la position de l'arbre) : le même arbre garde la
// même forme d'un affichage à l'autre. Les dimensions renseignées dans
// OpenStreetMap (height, diameter_crown) sont utilisées quand elles existent ;
// sinon la taille est générique, comme le dit le panneau.

import * as THREE from "three";
import maplibregl from "maplibre-gl";
import { projectionLocale } from "./projection-locale";
import type { ArbreOsm } from "../modules/soleil/fetch";

/** Verts des feuillus : tendres et frais, façon platane (retour du 29/11), pour trancher avec les résineux. */
const VERTS = [0x6b9b42, 0x7aa84c, 0x88b259, 0x5e8e3c, 0x729f47];
/** Verts des pins : plus sombres et plus bleutés. */
const VERTS_PINS = [0x234f32, 0x2b5a38, 0x1f4a2f, 0x30603e];
/**
 * Plafond de volumes dessinés. Les arbres LiDAR arrivent dans l'ordre de
 * lecture du raster (nord → sud) : au-delà du plafond, on garde les plus
 * proches du centre, jamais « les premiers de la liste » (sinon tout le sud
 * du cercle disparaît alors que ses ombres restent affichées).
 */
export const MAX_ARBRES = 12000;

/** Arbres à dessiner : tous sous le plafond, sinon les plus proches du centre. */
export function arbresADessiner(arbres: ArbreOsm[], lat0: number, lon0: number): ArbreOsm[] {
  if (arbres.length <= MAX_ARBRES) return arbres;
  const kLon = Math.cos((lat0 * Math.PI) / 180);
  const d2 = (a: ArbreOsm) => ((a.lon - lon0) * kLon) ** 2 + (a.lat - lat0) ** 2;
  return [...arbres].sort((a, b) => d2(a) - d2(b)).slice(0, MAX_ARBRES);
}

/** Pseudo-aléa stable dans [0, 1[, tiré des coordonnées. */
function alea(lat: number, lon: number, graine: number): number {
  const x = Math.sin(lat * 12.9898e3 + lon * 78.233e3 + graine * 37.719) * 43758.5453;
  return x - Math.floor(x);
}

/** Gabarit d'un arbre (m) : partagé par le volume 3D et le calcul d'ombre. */
export interface GabaritArbre {
  h: number;
  rayon: number;
  fut: number;
  /** Demi-hauteur et hauteur du centre du houppier. */
  sy: number;
  cy: number;
  resineux: boolean;
  /** Port : houppier rond (feuillus), cône (résineux élancés) ou ombrelle (pins parasols, résineux larges). */
  forme: "rond" | "cone" | "parasol" | "etale";
}
export function gabaritArbre(a: ArbreOsm): GabaritArbre {
  if (a.mesure && a.hauteur && a.couronne) return gabaritMesure(a.hauteur, a.couronne / 2, !!a.resineux);
  const r1 = alea(a.lat, a.lon, 1);
  const r2 = alea(a.lat, a.lon, 2);
  // Proportions d'un arbre urbain adulte (retours du 13/11) : fût court,
  // houppier large qui occupe l'essentiel de la hauteur.
  const h = Math.max(4, Math.min(32, a.hauteur ?? 8 + r1 * 8));
  const rayon = Math.max(1.5, Math.min(11, (a.couronne ?? 6 + r2 * 5) / 2));
  const resineux = !!a.resineux;
  const fut = resineux ? h * 0.15 : h * 0.28;
  // Le houppier remplit l'arbre du haut du fût au sommet, en restant
  // à peu près rond (ni galette, ni fuseau).
  const sy = resineux ? (h - fut) / 2.2 : Math.max(rayon * 0.75, Math.min(rayon * 1.15, (h - fut) / 2));
  const cy = resineux ? fut + 1.1 * sy : Math.max(fut + sy * 0.8, h - sy);
  return { h, rayon, fut, sy, cy, resineux, forme: resineux ? "cone" : "rond" };
}

/**
 * Port d'un arbre mesuré (LiDAR) : on respecte la hauteur et l'emprise du
 * houppier réelles, sans le ramener à une boule. L'essence n'est pas connue :
 * le port se déduit des proportions mesurées (retours du 19/11, Bormes-les-Mimosas).
 *  - résineux très large (houppier ≥ 0,8 × hauteur) : ombrelle du pin parasol,
 *    fût haut et houppier plat ;
 *  - résineux large (0,5 à 0,8) : port étalé du pin d'Alep, houppier plus
 *    épais et irrégulier, un peu incliné ;
 *  - résineux élancé : cône ;
 *  - feuillu : houppier ellipsoïdal, aplati quand il est plus large que haut.
 */
function gabaritMesure(hm: number, rayonM: number, resineux: boolean): GabaritArbre {
  const h = Math.max(3, Math.min(45, hm));
  const rayon = Math.max(1, Math.min(16, rayonM));
  if (resineux && (2 * rayon) / h >= 0.8) {
    // Retours du 20/11 : houppier épais (≈ 30 % de la hauteur), pas un chapeau
    // de champignon ; dessous bombé ; fût épais qui se divise en charpentières.
    const sy = Math.max(1.5, Math.min(h * 0.25, rayon * 0.65));
    const cy = h - sy * 0.95;
    return { h, rayon, fut: cy - sy * 0.5, sy, cy, resineux, forme: "parasol" };
  }
  if (resineux && (2 * rayon) / h >= 0.5) {
    const sy = Math.max(1.2, Math.min(h * 0.24, rayon * 0.7));
    const cy = h - sy;
    return { h, rayon, fut: cy - sy * 0.6, sy, cy, resineux, forme: "etale" };
  }
  if (resineux) {
    const fut = h * 0.15;
    const sy = (h - fut) / 2.2;
    return { h, rayon, fut, sy, cy: fut + 1.1 * sy, resineux, forme: "cone" };
  }
  const fut = h * 0.22;
  const sy = Math.max(rayon * 0.5, Math.min(rayon * 1.1, (h - fut) / 2));
  return { h, rayon, fut, sy, cy: Math.max(fut + sy * 0.7, h - sy), resineux, forme: "rond" };
}

/**
 * Houppier en ombrelle (pin parasol) : dôme large et épais, dessous bombé,
 * bord arrondi, facetté. Hauteur unité ≈ 1,45 (de −0,5 à 0,95).
 */
function geometrieParasol(): THREE.BufferGeometry {
  const profil = [
    [0, -0.5], [0.35, -0.47], [0.68, -0.38], [0.9, -0.22], [1, 0.02], [0.97, 0.28], [0.84, 0.55], [0.6, 0.78], [0.3, 0.92], [0, 0.95],
  ].map(([x, y]) => new THREE.Vector2(x, y));
  return new THREE.LatheGeometry(profil, 12);
}

export interface CoucheArbres3D extends maplibregl.CustomLayerInterface {
  setArbres(arbres: ArbreOsm[], lat0: number, lon0: number): void;
  setOpacite(o: number): void;
  /** Altitude du sol (m) sous chaque arbre quand le relief 3D est affiché ; null : sol plat. */
  setSol(sol: ((lon: number, lat: number) => number | null) | null): void;
  /** Lumière solaire (azimut et hauteur en degrés, couleur) ; null : éclairage neutre par défaut. */
  setSoleil(s: { azimut: number; hauteur: number; couleur: number; intensite: number } | null): void;
}

export function creerCoucheArbres3D(id: string): CoucheArbres3D {
  let map: maplibregl.Map | null = null;
  let renderer: THREE.WebGLRenderer | null = null;
  const scene = new THREE.Scene();
  const camera = new THREE.Camera();
  const groupe = new THREE.Group();
  scene.add(groupe);

  // Lumière douce : ciel et sol, plus un soleil rasant du sud-ouest.
  const ciel = new THREE.HemisphereLight(0xdce8f2, 0x4a4436, 1.0);
  scene.add(ciel);
  const soleil = new THREE.DirectionalLight(0xfff4e0, 1.25);
  soleil.position.set(-60, 120, 80);
  scene.add(soleil);

  const matTronc = new THREE.MeshStandardMaterial({ color: 0x5a3a20, roughness: 0.95, transparent: true });
  const matHouppier = new THREE.MeshStandardMaterial({ roughness: 1, flatShading: true, transparent: true });
  const geoTronc = new THREE.CylinderGeometry(0.14, 0.22, 1, 7, 1).translate(0, 0.5, 0);
  const geoFeuillus = [new THREE.IcosahedronGeometry(1, 1), new THREE.DodecahedronGeometry(1, 0)];
  const geoResineux = new THREE.ConeGeometry(1, 2.2, 8, 2);
  const geoParasol = geometrieParasol();

  let origine = maplibregl.MercatorCoordinate.fromLngLat([0, 0], 0);
  let echelle = origine.meterInMercatorCoordinateUnits();
  let derniers: { arbres: ArbreOsm[]; lat0: number; lon0: number } | null = null;
  let sol: ((lon: number, lat: number) => number | null) | null = null;

  function vider(): void {
    for (const o of [...groupe.children]) {
      groupe.remove(o);
      (o as THREE.InstancedMesh).dispose?.();
    }
  }

  const couche: CoucheArbres3D = {
    id,
    type: "custom",
    renderingMode: "3d",

    onAdd(m, gl) {
      map = m;
      renderer = new THREE.WebGLRenderer({ canvas: m.getCanvas(), context: gl as WebGLRenderingContext, antialias: true });
      renderer.autoClear = false;
      // Ré-ajout après une perte du contexte WebGL : on reconstruit les arbres.
      if (derniers) couche.setArbres(derniers.arbres, derniers.lat0, derniers.lon0);
    },

    render(_gl, args) {
      if (!renderer || groupe.children.length === 0) return;
      // Repère local : x = est (m), y = haut (m), z = sud (m), centré sur le site.
      const modele = new THREE.Matrix4()
        .makeTranslation(origine.x, origine.y, origine.z)
        .scale(new THREE.Vector3(echelle, -echelle, echelle))
        .multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2));
      camera.projectionMatrix = new THREE.Matrix4().fromArray(args.defaultProjectionData.mainMatrix as unknown as number[]).multiply(modele);
      renderer.resetState();
      // Fenêtre de rendu recalée sur la toile à chaque image : three.js retient
      // la taille de la toile à sa création, fausse après un redimensionnement
      // ou un changement de résolution (export de la vue 3D).
      const glc = renderer.getContext();
      renderer.setViewport(0, 0, glc.drawingBufferWidth, glc.drawingBufferHeight);
      renderer.render(scene, camera);
    },

    onRemove() {
      vider();
      renderer?.dispose();
      renderer = null;
    },

    setSol(f) {
      sol = f;
      if (derniers) couche.setArbres(derniers.arbres, derniers.lat0, derniers.lon0);
    },

    setArbres(arbres, lat0, lon0) {
      derniers = { arbres, lat0, lon0 };
      vider();
      origine = maplibregl.MercatorCoordinate.fromLngLat([lon0, lat0], 0);
      echelle = origine.meterInMercatorCoordinateUnits();
      const P = projectionLocale(lat0, lon0);
      const liste = arbresADessiner(arbres, lat0, lon0);

      // Fût, plus les charpentières des pins (trois pour le parasol, deux pour le pin d'Alep).
      const troncs = new THREE.InstancedMesh(geoTronc, matTronc, liste.length * 4);
      let nTroncs = 0;
      const parForme = [geoFeuillus[0], geoFeuillus[1], geoResineux, geoParasol].map((g) => ({ g, items: [] as THREE.Matrix4[], couleurs: [] as THREE.Color[] }));
      const m4 = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const axeY = new THREE.Vector3(0, 1, 0);

      liste.forEach((a) => {
        const x = P.x(a.lon);
        const z = P.z(a.lat);
        const r1 = alea(a.lat, a.lon, 1);
        const r2 = alea(a.lat, a.lon, 2);
        const r3 = alea(a.lat, a.lon, 3);
        const { rayon, fut, sy, cy, forme: port } = gabaritArbre(a);
        const y0 = sol?.(a.lon, a.lat) ?? 0;

        // Fût jusque dans le houppier ; plus épais pour les grands sujets.
        const ep = port === "parasol" ? 3.2 + rayon * 0.2 : port === "etale" ? 2.6 + rayon * 0.15 : 1.2 + rayon * 0.08;
        // Pin d'Alep : fût et houppier légèrement penchés (jusqu'à 10°), direction stable.
        const penche = port === "etale" ? (r3 - 0.5) * 0.35 : 0;
        const qT = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(Math.cos(r1 * 6.28), 0, Math.sin(r1 * 6.28)), penche);
        // Pins : le fût s'arrête à la fourche (60 % de la hauteur sous le houppier), puis les charpentières s'écartent.
        const pin = port === "parasol" || port === "etale";
        const fourche = pin ? fut * 0.62 : 0;
        m4.compose(new THREE.Vector3(x, y0, z), qT, new THREE.Vector3(ep, pin ? fourche + 0.3 : fut + rayon * 0.5, ep));
        troncs.setMatrixAt(nTroncs++, m4);
        if (pin) {
          const n = port === "parasol" ? 3 : 2;
          const haut = fut + sy * 0.15 - fourche; // jusque dans le houppier
          for (let b = 0; b < n; b++) {
            const az = r1 * 6.28 + (b * 2 * Math.PI) / n + (r2 - 0.5) * 0.6;
            const ecart = rayon * (port === "parasol" ? 0.42 : 0.3) * (0.8 + 0.4 * alea(a.lat, a.lon, 10 + b));
            const incl = Math.atan2(ecart, haut);
            const axe = new THREE.Vector3(Math.cos(az), 0, -Math.sin(az)).cross(axeY).normalize();
            // Composée avec l'inclinaison du fût (pin d'Alep), depuis le haut du fût penché.
            const qb = qT.clone().multiply(new THREE.Quaternion().setFromAxisAngle(axe, -incl));
            const lg = Math.hypot(ecart, haut);
            const base = new THREE.Vector3(0, fourche, 0).applyQuaternion(qT).add(new THREE.Vector3(x, y0, z));
            m4.compose(base, qb, new THREE.Vector3(ep * 0.62, lg, ep * 0.62));
            troncs.setMatrixAt(nTroncs++, m4);
          }
        }

        const forme = port === "parasol" ? parForme[3] : port === "cone" ? parForme[2] : port === "etale" ? parForme[1] : parForme[r3 < 0.55 ? 0 : 1];
        q.setFromAxisAngle(axeY, r1 * Math.PI * 2);
        // Houppier déporté du côté où penche le fût ; port étalé : un peu irrégulier (axes inégaux).
        const dep = Math.sin(penche) * cy;
        const pos = new THREE.Vector3(x - Math.sin(r1 * 6.28) * dep, y0 + cy, z + Math.cos(r1 * 6.28) * dep);
        const irr = port === "etale" ? 0.2 : port === "parasol" ? 0.12 : 0;
        const sx = rayon * (1 - irr / 2 + r2 * irr), sz = rayon * (1 + irr / 2 - r2 * irr);
        forme.items.push(new THREE.Matrix4().compose(pos, q.clone(), new THREE.Vector3(sx, sy, sz)));
        const teintes = port === "rond" ? VERTS : VERTS_PINS;
        forme.couleurs.push(new THREE.Color(teintes[Math.floor(r2 * teintes.length)]));
      });
      troncs.count = nTroncs;
      troncs.instanceMatrix.needsUpdate = true;
      // La caméra est la matrice de MapLibre : le tri par champ de vision de
      // three.js se trompe, on le désactive (quelques milliers d'arbres instanciés).
      troncs.frustumCulled = false;
      groupe.add(troncs);

      for (const f of parForme) {
        if (f.items.length === 0) continue;
        const mesh = new THREE.InstancedMesh(f.g, matHouppier, f.items.length);
        f.items.forEach((mat, k) => {
          mesh.setMatrixAt(k, mat);
          mesh.setColorAt(k, f.couleurs[k]);
        });
        mesh.instanceMatrix.needsUpdate = true;
        mesh.frustumCulled = false;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        groupe.add(mesh);
      }
      map?.triggerRepaint();
    },

    setSoleil(sol) {
      if (!sol) {
        soleil.position.set(-60, 120, 80);
        soleil.color.setHex(0xfff4e0);
        soleil.intensity = 1.25;
        ciel.intensity = 1.0;
      } else if (sol.hauteur <= 0) {
        // Nuit : lumière du ciel seule, très atténuée.
        soleil.intensity = 0;
        ciel.intensity = 0.35;
      } else {
        const az = (sol.azimut * Math.PI) / 180;
        const el = (sol.hauteur * Math.PI) / 180;
        // Repère local : x = est, y = haut, z = sud.
        soleil.position.set(Math.sin(az) * Math.cos(el) * 100, Math.sin(el) * 100, -Math.cos(az) * Math.cos(el) * 100);
        soleil.color.setHex(sol.couleur);
        soleil.intensity = 0.6 + 1.0 * sol.intensite;
        ciel.intensity = 0.55 + 0.45 * sol.intensite;
      }
      map?.triggerRepaint();
    },

    setOpacite(o) {
      matTronc.opacity = o;
      matHouppier.opacity = o;
      // Opaque : plus net et sans tri de transparence.
      matTronc.transparent = matHouppier.transparent = o < 0.99;
      matTronc.depthWrite = matHouppier.depthWrite = o >= 0.99;
      matTronc.needsUpdate = matHouppier.needsUpdate = true;
      map?.triggerRepaint();
    },
  };
  return couche;
}
