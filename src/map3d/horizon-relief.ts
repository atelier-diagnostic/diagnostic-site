// Horizon du relief en chaque point autour du site, pour l'ombre portée du
// terrain (collines, crêtes, pentes tournées à l'opposé du soleil).
//
// Même méthode que le masque du relief du module Soleil, mais sur une grille
// de points au lieu du seul site : pour chaque point et chacune des 72
// directions (pas de 5°), l'élévation de l'horizon est le plus grand
// atan((z − z0 − chute) / d) le long de la direction, z0 étant l'altitude du
// sol au point (œil au ras du sol : une pente qui monte vers le soleil
// masque déjà le soleil quand il est plus bas qu'elle) et `chute` la
// courbure de la Terre corrigée de la réfraction (coefficient 0,13).
//
// Altitudes : RGE ALTI® (IGN, modèle de terrain, sans bâtiments ni arbres),
// rééchantillonnées en deux grilles métriques autour du site : une fine
// (pas de la grille d'horizon) jusqu'à PORTEE_FINE_M au-delà du rayon, une
// grossière (PAS_LARGE_M) jusqu'à PORTEE_M. Hors couverture du RGE ALTI
// (étranger, mer) : point ignoré.
//
// Le soleil est derrière le relief, au point et à l'instant donnés, quand sa
// hauteur est inférieure à l'horizon dans son azimut (interpolé entre les
// deux directions voisines).

export const DIRECTIONS = 72;
export const PORTEE_M = 20_000;
export const PORTEE_FINE_M = 1_500;
export const PAS_LARGE_M = 100;
const R_TERRE = 6_371_000;
const REFRACTION = 0.13;

/** Grille d'altitudes métrique centrée sur le site (x vers l'est, y vers le nord), ligne 0 au nord. */
export interface GrilleAlt {
  n: number;
  pas: number;
  /** Demi-côté (m) : la grille couvre [-demi, demi]². */
  demi: number;
  z: Float32Array; // NaN hors couverture
}

/** Horizons : pour chaque point de la grille (n × n, ligne 0 au nord), 72 élévations en demi-degrés (0-180). */
export interface HorizonGrille {
  n: number;
  pas: number;
  demi: number;
  /** Élévation de l'horizon × 2 (demi-degrés), DIRECTIONS valeurs par point ; 255 = point hors couverture. */
  h: Uint8Array;
}

function altitude(g: GrilleAlt, x: number, y: number): number {
  const fi = (x + g.demi) / g.pas - 0.5;
  const fj = (g.demi - y) / g.pas - 0.5;
  const i = Math.floor(fi), j = Math.floor(fj);
  if (i < 0 || j < 0 || i >= g.n - 1 || j >= g.n - 1) return NaN;
  const a = fi - i, b = fj - j;
  const k = j * g.n + i;
  const z00 = g.z[k], z10 = g.z[k + 1], z01 = g.z[k + g.n], z11 = g.z[k + g.n + 1];
  return (z00 * (1 - a) + z10 * a) * (1 - b) + (z01 * (1 - a) + z11 * a) * b;
}

/**
 * Horizons de tous les points d'une grille n × n de pas `pas` centrée sur le
 * site. `progres(f)` : part faite (0-1), appelée de temps en temps.
 */
export function calculerHorizons(fine: GrilleAlt, large: GrilleAlt, n: number, pas: number, progres?: (f: number) => void): HorizonGrille {
  const demi = (n * pas) / 2;
  const h = new Uint8Array(n * n * DIRECTIONS);
  const ux = new Float64Array(DIRECTIONS), uy = new Float64Array(DIRECTIONS);
  for (let a = 0; a < DIRECTIONS; a++) {
    const r = ((a * 360) / DIRECTIONS) * (Math.PI / 180);
    ux[a] = Math.sin(r);
    uy[a] = Math.cos(r);
  }
  // Distances échantillonnées, communes à tous les points : pas fin au début,
  // puis croissance géométrique (8 % dans la grille fine, 12 % au-delà).
  const dist: number[] = [];
  const surFine: boolean[] = [];
  const limiteFine = fine.demi - demi; // ce qu'il reste de grille fine au bord du rayon
  for (let d = pas; d < PORTEE_M; ) {
    dist.push(d);
    const fin = d < limiteFine;
    surFine.push(fin);
    d = fin ? d + Math.max(pas, d * 0.08) : Math.max(d + PAS_LARGE_M, d * 1.12);
  }
  const chute = Float64Array.from(dist, (d) => ((d * d) / (2 * R_TERRE)) * (1 - REFRACTION));
  const nd = dist.length;
  // Boucle chaude : échantillonnage bilinéaire écrit en ligne (≈ 250 millions de lectures pour 200 × 200 points).
  const F = fine.z, Fn = fine.n, Fp = fine.pas, Fd = fine.demi;
  const L = large.z, Ln = large.n, Lp = large.pas, Ld = large.demi;
  for (let j = 0; j < n; j++) {
    const y = demi - (j + 0.5) * pas;
    for (let i = 0; i < n; i++) {
      const x = -demi + (i + 0.5) * pas;
      const k = (j * n + i) * DIRECTIONS;
      const z0 = altitude(fine, x, y);
      if (!Number.isFinite(z0)) {
        h.fill(255, k, k + DIRECTIONS);
        continue;
      }
      for (let a = 0; a < DIRECTIONS; a++) {
        const dx = ux[a], dy = uy[a];
        let max = 0; // tangente de l'horizon (0 : horizon plat ou plus bas)
        for (let s = 0; s < nd; s++) {
          const d = dist[s];
          const px = x + dx * d, py = y + dy * d;
          let G: Float32Array, n2: number, fi: number, fj: number;
          if (surFine[s]) {
            G = F; n2 = Fn; fi = (px + Fd) / Fp - 0.5; fj = (Fd - py) / Fp - 0.5;
          } else {
            G = L; n2 = Ln; fi = (px + Ld) / Lp - 0.5; fj = (Ld - py) / Lp - 0.5;
          }
          const ii = fi | 0, jj = fj | 0;
          if (fi < 0 || fj < 0 || ii >= n2 - 1 || jj >= n2 - 1) continue;
          const ta = fi - ii, tb = fj - jj;
          const q = jj * n2 + ii;
          const z = (G[q] * (1 - ta) + G[q + 1] * ta) * (1 - tb) + (G[q + n2] * (1 - ta) + G[q + n2 + 1] * ta) * tb;
          if (!(z === z)) continue; // NaN : hors couverture
          const t = (z - z0 - chute[s]) / d;
          if (t > max) max = t;
        }
        h[k + a] = Math.min(180, Math.round(Math.atan(max) * (360 / Math.PI)));
      }
    }
    if (progres && j % 8 === 0) progres(j / n);
  }
  return { n, pas, demi, h };
}

/** Élévation de l'horizon (°) au point k pour l'azimut donné (°, 0 = nord) ; NaN hors couverture. */
export function horizonA(g: HorizonGrille, k: number, azimutDeg: number): number {
  const b = k * DIRECTIONS;
  if (g.h[b] === 255) return NaN;
  const f = (((azimutDeg % 360) + 360) % 360) / (360 / DIRECTIONS);
  const a0 = Math.floor(f) % DIRECTIONS;
  const a1 = (a0 + 1) % DIRECTIONS;
  const t = f - Math.floor(f);
  return (g.h[b + a0] * (1 - t) + g.h[b + a1] * t) / 2;
}

/** Points de la grille où le soleil est derrière le relief (1), devant (0), hors couverture (2). */
export function ombreRelief(g: HorizonGrille, azimutDeg: number, hauteurDeg: number): Uint8Array {
  const out = new Uint8Array(g.n * g.n);
  for (let k = 0; k < out.length; k++) {
    const e = horizonA(g, k, azimutDeg);
    out[k] = Number.isNaN(e) ? 2 : hauteurDeg < e ? 1 : 0;
  }
  return out;
}
