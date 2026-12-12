// Heures de soleil cumulées au sol sur une journée, dans le périmètre.
//
// Méthode : le sol est découpé en cellules carrées ; pour chaque pas de temps
// (soleil levé), l'ombre de chaque bâtiment (même géométrie que la couche
// « Ombres portées » : prisme droit sur sol plat) est rastérisée sur la
// grille ; une cellule hors de toute ombre reçoit la durée du pas. Les
// cellules sous un bâtiment (toitures) sont exclues.
//
// Arbres (si le LiDAR HD est publié) : la canopée mesurée (végétation ≥ 3 m,
// hauteur du dessus des houppiers, maille ≈ 1 m) ; chaque pixel boisé porte
// un houppier entre sa base estimée et son sommet mesuré.
// L'ombre de ce houppier au sol va de base / tan(h) à sommet / tan(h) dans la
// direction opposée au soleil : sous la base, le tronc laisse passer la
// lumière. Un houppier n'est pas opaque : la cellule ombrée reçoit la part de
// lumière transmise (constantes ci-dessous, hypothèses déclarées).
//
// Relief (si fourni) : un point est à l'ombre quand le soleil est sous
// l'horizon du terrain vu de ce point (horizon-relief.ts).
//
// Limites : toits plats, ombres des bâtiments et des arbres calculées comme
// sur sol plat (même dans une pente), ciel clair (pas de nuages), arbres et
// bâtiments hors du cercle ignorés. La base des houppiers et leur transparence sont estimées, pas
// mesurées : le LiDAR aérien voit le dessus des arbres, pas leur dessous.

import { DEFAULT_HEIGHT_M, MAX_SHADOW_M, type ShadowBuilding } from "./shadows";
import { ombreRelief, type HorizonGrille } from "./horizon-relief";

type XY = [number, number];

export interface PasSoleil {
  azimuthDeg: number;
  elevationDeg: number;
  /** Durée représentée par le pas (h). */
  dureeH: number;
}

export interface CarteEnsoleillement {
  /** Heures de soleil par cellule, ligne par ligne du nord au sud ; NaN sous un bâtiment ou hors périmètre. */
  heures: Float32Array;
  nx: number;
  ny: number;
  /** Taille d'une cellule (m) et demi-côté de la grille (m), centrée sur le site. */
  cellule: number;
  demiCote: number;
  /** Durée du jour (h, soleil levé). */
  jourH: number;
}

const M_PAR_DEG_LAT = 110_540;

/**
 * Base du houppier rapportée à la hauteur de l'arbre (estimée : même valeur
 * que le volume 3D de la canopée). Sous la base, le soleil passe.
 */
export const BASE_HOUPPIER = 0.45;

/**
 * Part du rayonnement direct transmise à travers un houppier (0 = opaque).
 * Ordres de grandeur de la littérature sur les arbres urbains isolés
 * (ex. Heisler, 1986) : 10 à 30 % en feuilles, 40 à 70 % pour un feuillu
 * sans feuilles, résineux peu variables. Valeurs médianes retenues.
 */
export const TRANSMISSION = { feuillesEte: 0.2, feuillesHiver: 0.6, resineux: 0.15 } as const;

/**
 * Feuillaison des feuillus (jour de l'année, année non bissextile) :
 * sans feuilles avant le 15 mars et après le 30 novembre, en feuilles du
 * 1er mai au 15 octobre, transition linéaire entre les deux. Calendrier
 * moyen pour la France métropolitaine de plaine, hypothèse déclarée.
 */
const FEUILLAISON = { debut: 74, plein: 121, chute: 288, nu: 334 };

/** Transmission d'un feuillu le jour donné (« AAAA-MM-JJ »). */
export function transmissionFeuillus(jour: string): number {
  const [, m, d] = jour.split("-").map(Number);
  const q = Math.round((Date.UTC(2001, m - 1, d) - Date.UTC(2001, 0, 1)) / 86_400_000) + 1;
  const { feuillesEte: ete, feuillesHiver: hiver } = TRANSMISSION;
  const { debut, plein, chute, nu } = FEUILLAISON;
  if (q <= debut || q >= nu) return hiver;
  if (q >= plein && q <= chute) return ete;
  const t = q < plein ? (q - debut) / (plein - debut) : (nu - q) / (nu - chute);
  return hiver + (ete - hiver) * t;
}

/** Canopée mesurée : hauteurs (m, 0 hors canopée) sur une grille lon/lat, coin nord-ouest. */
export interface CanopeeGrille {
  largeur: number;
  hauteur: number;
  h: Float32Array;
  resineux: Uint8Array;
  ouest: number;
  nord: number;
  pasLon: number;
  pasLat: number;
}

/** Transmission retenue pour le jour : feuillus (selon la saison) et résineux. */
export interface TransmissionArbres {
  feuillus: number;
  resineux: number;
}

/** Remplit les cellules dont le centre est dans le polygone (règle pair-impair). */
function rasteriser(poly: XY[], nx: number, ny: number, c: number, demi: number, marquer: (i: number) => void): void {
  let ymin = Infinity, ymax = -Infinity;
  for (const [, y] of poly) {
    if (y < ymin) ymin = y;
    if (y > ymax) ymax = y;
  }
  // Ligne j : centre à y = demi − (j + 0,5)·c (ligne 0 au nord).
  const j0 = Math.max(0, Math.ceil((demi - ymax) / c - 0.5));
  const j1 = Math.min(ny - 1, Math.floor((demi - ymin) / c - 0.5));
  const xs: number[] = [];
  for (let j = j0; j <= j1; j++) {
    const yc = demi - (j + 0.5) * c;
    xs.length = 0;
    for (let k = 0, n = poly.length, l = n - 1; k < n; l = k++) {
      const [xa, ya] = poly[k];
      const [xb, yb] = poly[l];
      if (ya > yc !== yb > yc) xs.push(xa + ((yc - ya) * (xb - xa)) / (yb - ya));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const i0 = Math.max(0, Math.ceil((xs[k] + demi) / c - 0.5));
      const i1 = Math.min(nx - 1, Math.floor((xs[k + 1] + demi) / c - 0.5));
      for (let i = i0; i <= i1; i++) marquer(j * nx + i);
    }
  }
}

const croix = (o: XY, a: XY, b: XY) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
function enveloppe(points: XY[]): XY[] {
  const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const bas: XY[] = [];
  for (const p of pts) {
    while (bas.length >= 2 && croix(bas[bas.length - 2], bas[bas.length - 1], p) <= 0) bas.pop();
    bas.push(p);
  }
  const haut: XY[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (haut.length >= 2 && croix(haut[haut.length - 2], haut[haut.length - 1], p) <= 0) haut.pop();
    haut.push(p);
  }
  return bas.slice(0, -1).concat(haut.slice(0, -1));
}
function convexe(p: XY[]): boolean {
  let signe = 0;
  for (let i = 0; i < p.length; i++) {
    const c = croix(p[i], p[(i + 1) % p.length], p[(i + 2) % p.length]);
    if (Math.abs(c) < 1e-9) continue;
    if (signe === 0) signe = Math.sign(c);
    else if (Math.sign(c) !== signe) return false;
  }
  return true;
}

export function calculerEnsoleillement(
  batiments: ShadowBuilding[],
  lat0: number,
  lon0: number,
  rayonM: number,
  pas: PasSoleil[],
  cellule = 2,
  arbres: { canopee: CanopeeGrille; transmission: TransmissionArbres } | null = null,
  relief: HorizonGrille | null = null,
): CarteEnsoleillement {
  const mLon = 111_320 * Math.cos((lat0 * Math.PI) / 180);
  const demi = Math.ceil(rayonM / cellule) * cellule;
  const nx = Math.round((2 * demi) / cellule);
  const ny = nx;
  const n = nx * ny;
  const anneaux: { ring: XY[]; h: number }[] = batiments
    .map((b) => {
      let ring = b.ring.map(([lon, lat]) => [(lon - lon0) * mLon, (lat - lat0) * M_PAR_DEG_LAT] as XY);
      const d = ring[ring.length - 1];
      if (ring.length > 1 && d[0] === ring[0][0] && d[1] === ring[0][1]) ring = ring.slice(0, -1);
      return { ring, h: b.heightM ?? DEFAULT_HEIGHT_M };
    })
    .filter((b) => b.ring.length >= 3);

  // Cellules exclues : sous un bâtiment ou hors du cercle du périmètre.
  const exclue = new Uint8Array(n);
  for (const b of anneaux) rasteriser(b.ring, nx, ny, cellule, demi, (i) => (exclue[i] = 1));
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const x = -demi + (i + 0.5) * cellule;
      const y = demi - (j + 0.5) * cellule;
      if (x * x + y * y > rayonM * rayonM) exclue[j * nx + i] = 1;
    }

  // Canopée à sa maille native (≈ 1 m) : chaque pixel boisé, en mètres
  // autour du site, avec sa hauteur et son essence. Gardée à sa finesse (et non
  // ramenée aux cellules de 2 m) pour ne pas grossir les petits houppiers.
  const ax: number[] = [], ay: number[] = [], ah: number[] = [], ar: number[] = [];
  if (arbres) {
    const g = arbres.canopee;
    const marge = demi + MAX_SHADOW_M;
    for (let jj = 0; jj < g.hauteur; jj++) {
      const y = (g.nord - (jj + 0.5) * g.pasLat - lat0) * M_PAR_DEG_LAT;
      if (Math.abs(y) > marge) continue;
      for (let ii = 0; ii < g.largeur; ii++) {
        const k = jj * g.largeur + ii;
        const v = g.h[k];
        if (!(v > 0)) continue;
        const x = (g.ouest + (ii + 0.5) * g.pasLon - lon0) * mLon;
        if (Math.abs(x) > marge) continue;
        ax.push(x);
        ay.push(y);
        ah.push(v);
        ar.push(g.resineux[k]);
      }
    }
  }
  const pasArbre = arbres ? Math.min(arbres.canopee.pasLat * M_PAR_DEG_LAT, cellule) : cellule;

  const heures = new Float32Array(n);
  const ombre = new Int32Array(n).fill(-1);
  /** Lumière reçue au pas courant par les cellules ombrées par un arbre seulement (0 à 1). */
  const lumiere = new Float32Array(n).fill(1);
  const toucheArbre = new Int32Array(n).fill(-1);
  let jourH = 0;
  // Relief : point d'horizon le plus proche de chaque cellule (même repère métrique centré sur le site).
  const pointRelief = relief ? new Int32Array(n) : null;
  if (relief && pointRelief)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const x = -demi + (i + 0.5) * cellule, y = demi - (j + 0.5) * cellule;
        const hi = Math.floor((x + relief.demi) / relief.pas), hj = Math.floor((relief.demi - y) / relief.pas);
        pointRelief[j * nx + i] = hi < 0 || hj < 0 || hi >= relief.n || hj >= relief.n ? -1 : hj * relief.n + hi;
      }
  pas.forEach((p, k) => {
    if (p.elevationDeg <= 0.5) return;
    jourH += p.dureeH;
    const tan = Math.tan((p.elevationDeg * Math.PI) / 180);
    const az = (p.azimuthDeg * Math.PI) / 180;
    const ux = -Math.sin(az);
    const uy = -Math.cos(az);
    const marquer = (i: number) => (ombre[i] = k);
    for (const b of anneaux) {
      const L = Math.min(b.h / tan, MAX_SHADOW_M);
      const dx = ux * L;
      const dy = uy * L;
      const decale = b.ring.map(([x, y]) => [x + dx, y + dy] as XY);
      if (convexe(b.ring)) {
        rasteriser(enveloppe([...b.ring, ...decale]), nx, ny, cellule, demi, marquer);
      } else {
        // Forme concave : emprise décalée et quadrilatères balayés par chaque arête.
        rasteriser(decale, nx, ny, cellule, demi, marquer);
        for (let a = 0; a < b.ring.length; a++) {
          const p0 = b.ring[a];
          const p1 = b.ring[(a + 1) % b.ring.length];
          rasteriser([p0, p1, [p1[0] + dx, p1[1] + dy], [p0[0] + dx, p0[1] + dy]], nx, ny, cellule, demi, marquer);
        }
      }
    }
    if (arbres && ah.length) {
      // Ombre de chaque houppier : segment de base / tan à sommet / tan,
      // parcouru au pas de la canopée. Plusieurs houppiers sur une cellule : on
      // retient le plus opaque (pas de cumul, pour ne pas assombrir à l'excès).
      const { feuillus, resineux } = arbres.transmission;
      for (let c = 0; c < ah.length; c++) {
        const h = ah[c];
        const t = ar[c] ? resineux : feuillus;
        const d0 = Math.min((h * BASE_HOUPPIER) / tan, MAX_SHADOW_M);
        const d1 = Math.min(h / tan, MAX_SHADOW_M);
        for (let d = d0; d <= d1 + 1e-6; d += pasArbre) {
          const i = Math.floor((ax[c] + ux * d + demi) / cellule);
          const j = Math.floor((demi - (ay[c] + uy * d)) / cellule);
          if (i < 0 || i >= nx || j < 0 || j >= ny) continue;
          const q = j * nx + i;
          if (toucheArbre[q] !== k) {
            toucheArbre[q] = k;
            lumiere[q] = t;
          } else if (t < lumiere[q]) lumiere[q] = t;
        }
      }
    }
    if (relief && pointRelief) {
      // Soleil derrière le relief : ombre pleine, comme celle d'un bâtiment.
      const derriere = ombreRelief(relief, p.azimuthDeg, p.elevationDeg);
      for (let i = 0; i < n; i++) {
        const q = pointRelief[i];
        if (q >= 0 && derriere[q] === 1) ombre[i] = k;
      }
    }
    for (let i = 0; i < n; i++) {
      if (ombre[i] === k) continue;
      heures[i] += toucheArbre[i] === k ? p.dureeH * lumiere[i] : p.dureeH;
    }
  });
  for (let i = 0; i < n; i++) if (exclue[i]) heures[i] = NaN;
  return { heures, nx, ny, cellule, demiCote: demi, jourH };
}
