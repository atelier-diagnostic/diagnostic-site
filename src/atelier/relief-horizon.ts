// Lecture du relief pour l'ombre portée du terrain : tuiles d'altitudes du
// RGE ALTI® (mêmes requêtes et même cache que le terrain 3D), rééchantillonnées
// en deux grilles métriques centrées sur le site, puis horizons calculés dans
// un worker.

import { altitudesTuile, TAILLE_TUILE } from "./relief-dem";
import { PAS_LARGE_M, PORTEE_FINE_M, PORTEE_M, type GrilleAlt, type HorizonGrille } from "../map3d/horizon-relief";
import type { HorizonRequest, HorizonResponse } from "../map3d/horizon-worker";

const M_PAR_DEG_LAT = 110_540;
/** Points de la grille d'horizon par côté, au plus (≈ 3 s de calcul pour 200 × 200). */
export const N_MAX = 200;
/** Pas le plus fin de la grille d'horizon (m) : au-delà, le RGE ALTI 1 m apporte surtout du bruit. */
export const PAS_MIN = 5;

/** Rayon et pas de la grille d'horizon pour un rayon d'analyse. */
export function grilleHorizon(rayonM: number): { demi: number; pas: number; n: number } {
  const demi = Math.max(100, Math.min(rayonM, 2000));
  const pas = Math.max(PAS_MIN, Math.ceil((2 * demi) / N_MAX));
  const n = Math.ceil((2 * demi) / pas);
  return { demi: (n * pas) / 2, pas, n };
}

const valide = (v: number) => Number.isFinite(v) && v > -1000 && v < 9000;

/** Grille métrique (pas, demi-côté) autour de (lat0, lon0), altitudes lues au zoom adapté. */
async function grille(lat0: number, lon0: number, pas: number, demi: number, zoomMax: number): Promise<GrilleAlt> {
  const n = Math.ceil((2 * demi) / pas);
  demi = (n * pas) / 2;
  const cos = Math.cos((lat0 * Math.PI) / 180);
  const mLon = 111_320 * cos;
  // Zoom dont le pixel au sol est à peu près le pas demandé.
  const z = Math.max(6, Math.min(zoomMax, Math.round(Math.log2((156_543.03 * cos) / pas))));
  const monde = TAILLE_TUILE * 2 ** z;
  const px = (lon: number) => ((lon + 180) / 360) * monde;
  const py = (lat: number) => {
    const r = (lat * Math.PI) / 180;
    return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * monde;
  };
  const ouest = lon0 - demi / mLon, est = lon0 + demi / mLon;
  const nord = lat0 + demi / M_PAR_DEG_LAT, sud = lat0 - demi / M_PAR_DEG_LAT;
  const tx0 = Math.floor(px(ouest) / TAILLE_TUILE), tx1 = Math.floor(px(est) / TAILLE_TUILE);
  const ty0 = Math.floor(py(nord) / TAILLE_TUILE), ty1 = Math.floor(py(sud) / TAILLE_TUILE);
  const tuiles = new Map<string, Float32Array | null>();
  const travaux: Promise<void>[] = [];
  for (let ty = ty0; ty <= ty1; ty++)
    for (let tx = tx0; tx <= tx1; tx++)
      travaux.push(
        altitudesTuile(z, tx, ty).then(
          (a) => void tuiles.set(`${tx}/${ty}`, a),
          () => void tuiles.set(`${tx}/${ty}`, null), // tuile perdue : points ignorés, pas inventés
        ),
      );
  await Promise.all(travaux);
  const lire = (X: number, Y: number): number => {
    const tx = Math.floor(X / TAILLE_TUILE), ty = Math.floor(Y / TAILLE_TUILE);
    const t = tuiles.get(`${tx}/${ty}`);
    if (!t) return NaN;
    const v = t[(Math.floor(Y) - ty * TAILLE_TUILE) * TAILLE_TUILE + (Math.floor(X) - tx * TAILLE_TUILE)];
    return valide(v) ? v : NaN;
  };
  const zs = new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    const Y = py(lat0 + (demi - (j + 0.5) * pas) / M_PAR_DEG_LAT);
    for (let i = 0; i < n; i++) zs[j * n + i] = lire(px(lon0 + (-demi + (i + 0.5) * pas) / mLon), Y);
  }
  return { n, pas, demi, z: zs };
}

export interface HorizonSite {
  lat0: number;
  lon0: number;
  horizon: HorizonGrille;
  /** Part des points de la grille couverts par le RGE ALTI (0-1). */
  couverture: number;
}

let worker: Worker | null = null;
let demande = 0;

/** Horizons du relief autour du site ; `etat(texte)` suit l'avancement. */
export async function horizonsSite(lat0: number, lon0: number, rayonM: number, etat: (t: string) => void): Promise<HorizonSite> {
  const { demi, pas, n } = grilleHorizon(rayonM);
  etat("Lecture du relief (RGE ALTI)…");
  const [fine, large] = await Promise.all([
    grille(lat0, lon0, pas, demi + PORTEE_FINE_M, 16),
    grille(lat0, lon0, PAS_LARGE_M, PORTEE_M + PAS_LARGE_M, 12),
  ]);
  worker ??= new Worker(new URL("../map3d/horizon-worker.ts", import.meta.url), { type: "module" });
  const id = ++demande;
  const w = worker;
  const horizon = await new Promise<HorizonGrille>((ok, ko) => {
    const surMessage = (e: MessageEvent<HorizonResponse>) => {
      if (e.data.id !== id) return;
      if ("progres" in e.data) etat(`Calcul des horizons… ${Math.round(e.data.progres * 100)} %`);
      else {
        w.removeEventListener("message", surMessage);
        ok(e.data.horizon);
      }
    };
    w.addEventListener("message", surMessage);
    w.addEventListener("error", (e) => ko(new Error(e.message)), { once: true });
    w.postMessage({ id, fine, large, n, pas } satisfies HorizonRequest, [fine.z.buffer, large.z.buffer]);
  });
  let ok = 0;
  for (let k = 0; k < n * n; k++) if (horizon.h[k * 72] !== 255) ok++;
  return { lat0, lon0, horizon, couverture: ok / (n * n) };
}
