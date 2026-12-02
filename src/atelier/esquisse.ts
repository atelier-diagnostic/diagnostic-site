// Esquisse importée dans l'atelier : une image raster (croquis scanné, export
// de plan, capture) posée sur la carte comme une couche, avec sa transparence.
//
// Calage :
//  - par deux points : un repère cliqué sur l'esquisse, puis sa position réelle,
//    deux fois. On en déduit une similitude (position, échelle, rotation, sans
//    déformation) calculée dans la projection de Mercator de la carte ;
//  - ou par fichier de géoréférencement (.pgw, .jgw, .wld…) livré avec l'image,
//    en Lambert-93, WGS84 ou Web Mercator (le système le plus proche du site
//    est retenu) ;
//  - les deux repères restent ensuite déplaçables (réglage fin à la souris).
//
// L'image ne quitte pas le navigateur : elle est gardée dans IndexedDB.

import { depuisL93 } from "./lambert93";

/** Un repère : un pixel de l'image (u vers la droite, v vers le bas) et sa position sur la carte. */
export interface Ancre {
  u: number;
  v: number;
  lon: number;
  lat: number;
}

export interface EsquisseStockee {
  nom: string;
  image: Blob;
  largeur: number;
  hauteur: number;
  /** Blanc du papier rendu transparent (croquis sur fond blanc). */
  papier: boolean;
  ancres: [Ancre, Ancre];
  /** Origine du calage, pour la légende et la note. */
  calage: "provisoire" | "points" | "fichier";
  /** Système du fichier de géoréférencement, le cas échéant. */
  systeme?: string;
}

/** Coins de l'image, dans l'ordre attendu par MapLibre : haut-gauche, haut-droit, bas-droit, bas-gauche. */
export type Coins = [[number, number], [number, number], [number, number], [number, number]];

// --- Mercator (mètres) ---------------------------------------------------------------
const R = 6378137;
export const versMerc = (lon: number, lat: number): [number, number] => [
  (R * lon * Math.PI) / 180,
  R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)),
];
export const depuisMerc = (x: number, y: number): [number, number] => [
  (x / R) * (180 / Math.PI),
  (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * (180 / Math.PI),
];

// --- Similitude pixel → Mercator, en nombres complexes -----------------------------
// z = u − i·v (pixel, axe vertical retourné), w = X + i·Y (Mercator) ; w = a·z + b.
type Cx = [number, number];
const sub = (p: Cx, q: Cx): Cx => [p[0] - q[0], p[1] - q[1]];
const mul = (p: Cx, q: Cx): Cx => [p[0] * q[0] - p[1] * q[1], p[0] * q[1] + p[1] * q[0]];
const div = (p: Cx, q: Cx): Cx => {
  const d = q[0] * q[0] + q[1] * q[1];
  return [(p[0] * q[0] + p[1] * q[1]) / d, (p[1] * q[0] - p[0] * q[1]) / d];
};

export interface Similitude {
  a: Cx;
  b: Cx;
}

export function similitude(ancres: [Ancre, Ancre]): Similitude {
  const z1: Cx = [ancres[0].u, -ancres[0].v];
  const z2: Cx = [ancres[1].u, -ancres[1].v];
  const w1 = versMerc(ancres[0].lon, ancres[0].lat);
  const w2 = versMerc(ancres[1].lon, ancres[1].lat);
  const a = div(sub(w2, w1), sub(z2, z1));
  return { a, b: sub(w1, mul(a, z1)) };
}

/** Pixel → [lon, lat]. */
export function pixelVersCarte(s: Similitude, u: number, v: number): [number, number] {
  const w = mul(s.a, [u, -v]);
  return depuisMerc(w[0] + s.b[0], w[1] + s.b[1]);
}

/** [lon, lat] → pixel (u, v). */
export function carteVersPixel(s: Similitude, lon: number, lat: number): [number, number] {
  const z = div(sub(versMerc(lon, lat), s.b), s.a);
  return [z[0], -z[1]];
}

export function coins(e: Pick<EsquisseStockee, "largeur" | "hauteur" | "ancres">): Coins {
  const s = similitude(e.ancres);
  const W = e.largeur, H = e.hauteur;
  return [pixelVersCarte(s, 0, 0), pixelVersCarte(s, W, 0), pixelVersCarte(s, W, H), pixelVersCarte(s, 0, H)];
}

/** Échelle (m au sol par pixel) et rotation (degrés, sens horaire depuis le nord) du calage. */
export function lectureCalage(e: Pick<EsquisseStockee, "ancres">): { mParPixel: number; rotation: number } {
  const s = similitude(e.ancres);
  const lat = (e.ancres[0].lat + e.ancres[1].lat) / 2;
  const mParPixel = Math.hypot(s.a[0], s.a[1]) * Math.cos((lat * Math.PI) / 180);
  // arg(a) : rotation anti-horaire de l'image ; on l'exprime en sens horaire.
  let rotation = (-Math.atan2(s.a[1], s.a[0]) * 180) / Math.PI;
  if (rotation <= -180) rotation += 360;
  return { mParPixel, rotation };
}

/** Placement provisoire : image droite (nord en haut), centrée, large de `largeurM` mètres. */
export function ancresProvisoires(largeur: number, hauteur: number, lon: number, lat: number, largeurM: number): [Ancre, Ancre] {
  const [x, y] = versMerc(lon, lat);
  const demi = largeurM / 2 / Math.cos((lat * Math.PI) / 180); // mètres → unités Mercator
  const g = depuisMerc(x - demi, y), d = depuisMerc(x + demi, y);
  return [
    { u: 0, v: hauteur / 2, lon: g[0], lat: g[1] },
    { u: largeur, v: hauteur / 2, lon: d[0], lat: d[1] },
  ];
}

/** Déplace les deux repères d'un même vecteur (en Mercator). */
export function translater(ancres: [Ancre, Ancre], dx: number, dy: number): [Ancre, Ancre] {
  return ancres.map((a) => {
    const [x, y] = versMerc(a.lon, a.lat);
    const [lon, lat] = depuisMerc(x + dx, y + dy);
    return { ...a, lon, lat };
  }) as [Ancre, Ancre];
}

// --- Fichier de géoréférencement (world file) ----------------------------------------
export const EXT_WORLD = /\.(pgw|pngw|jgw|jpgw|jpegw|wld|tfw|gfw|wpw)$/i;

/**
 * Lit un fichier de géoréférencement (six lignes : A, D, B, E, C, F ; C et F au
 * centre du pixel haut-gauche) et en tire deux repères. Le système n'y est pas
 * écrit : on essaie Lambert-93, WGS84 et Web Mercator, et l'on retient celui qui
 * pose l'image le plus près du site.
 */
export function ancresDepuisWorld(
  texte: string,
  largeur: number,
  hauteur: number,
  pres: { lon: number; lat: number },
): { ancres: [Ancre, Ancre]; systeme: string; distanceKm: number } | null {
  const n = texte.trim().split(/\s+/).map((t) => Number(t.replace(",", ".")));
  if (n.length < 6 || n.slice(0, 6).some((v) => !Number.isFinite(v))) return null;
  const [A, D, B, E, C, F] = n;
  const proj = (u: number, v: number): [number, number] => [A * u + B * v + C - (A + B) / 2, D * u + E * v + F - (D + E) / 2];
  const systemes: { nom: string; vers: (x: number, y: number) => [number, number] | null }[] = [
    { nom: "Lambert-93", vers: (x, y) => (x > -500_000 && x < 2_000_000 && y > 5_500_000 && y < 7_500_000 ? (([la, lo]) => [lo, la] as [number, number])(depuisL93(x, y)) : null) },
    { nom: "WGS84 (degrés)", vers: (x, y) => (Math.abs(x) <= 180 && Math.abs(y) <= 90 ? [x, y] : null) },
    { nom: "Web Mercator", vers: (x, y) => (Math.abs(x) < 20_100_000 && Math.abs(y) < 20_100_000 ? depuisMerc(x, y) : null) },
  ];
  // Repères aux milieux des bords gauche et droit (une similitude les reproduit exactement).
  const p1 = proj(0, hauteur / 2), p2 = proj(largeur, hauteur / 2), pc = proj(largeur / 2, hauteur / 2);
  let mieux: { ancres: [Ancre, Ancre]; systeme: string; distanceKm: number } | null = null;
  for (const s of systemes) {
    const g1 = s.vers(...p1), g2 = s.vers(...p2), gc = s.vers(...pc);
    if (!g1 || !g2 || !gc) continue;
    const dKm = distanceKm(gc[0], gc[1], pres.lon, pres.lat);
    if (!mieux || dKm < mieux.distanceKm)
      mieux = {
        systeme: s.nom,
        distanceKm: dKm,
        ancres: [
          { u: 0, v: hauteur / 2, lon: g1[0], lat: g1[1] },
          { u: largeur, v: hauteur / 2, lon: g2[0], lat: g2[1] },
        ],
      };
  }
  return mieux;
}

function distanceKm(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const r = Math.PI / 180;
  const x = (lon2 - lon1) * r * Math.cos(((lat1 + lat2) / 2) * r);
  const y = (lat2 - lat1) * r;
  return Math.hypot(x, y) * 6371;
}

// --- Image -----------------------------------------------------------------------------
/** Côté maximal gardé (pixels) : au-delà, l'image est réduite (mémoire graphique, stockage). */
export const COTE_MAX = 4096;

/** Lit l'image, la réduit au besoin ; rend le blob gardé et ses dimensions. */
export async function preparerImage(
  fichier: File,
): Promise<{ image: Blob; largeur: number; hauteur: number; reduite: boolean; origine: { largeur: number; hauteur: number } }> {
  const bmp = await createImageBitmap(fichier);
  const origine = { largeur: bmp.width, hauteur: bmp.height };
  const k = Math.min(1, COTE_MAX / Math.max(bmp.width, bmp.height));
  if (k === 1) {
    const r = { image: fichier as Blob, largeur: bmp.width, hauteur: bmp.height, reduite: false, origine };
    bmp.close();
    return r;
  }
  const W = Math.round(bmp.width * k), H = Math.round(bmp.height * k);
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bmp, 0, 0, W, H);
  bmp.close();
  const type = fichier.type === "image/jpeg" ? "image/jpeg" : "image/png";
  const image = await new Promise<Blob>((ok, ko) => cv.toBlob((b) => (b ? ok(b) : ko(new Error("Réduction impossible"))), type, 0.92));
  return { image, largeur: W, hauteur: H, reduite: true, origine };
}

/**
 * Papier transparent : le blanc devient transparent, les traits gardent leur
 * couleur (« couleur vers transparence », comme un calque posé sur la carte).
 * Les gris très clairs du scan (sous 6 % d'encre) sont effacés.
 */
export async function papierTransparent(image: Blob): Promise<Blob> {
  const bmp = await createImageBitmap(image);
  const cv = document.createElement("canvas");
  cv.width = bmp.width;
  cv.height = bmp.height;
  const ctx = cv.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const img = ctx.getImageData(0, 0, cv.width, cv.height);
  const d = img.data;
  const SEUIL = 0.06;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    // Part d'encre : distance au blanc, sur la composante la plus sombre.
    let a = (255 - Math.min(r, g, b)) / 255;
    a = a <= SEUIL ? 0 : (a - SEUIL) / (1 - SEUIL);
    if (a <= 0) {
      d[i + 3] = 0;
      continue;
    }
    // Couleur d'encre telle que, posée à l'opacité a sur du blanc, elle redonne le pixel.
    const ink = (c: number) => Math.max(0, Math.min(255, Math.round(255 - (255 - c) / a)));
    d[i] = ink(r);
    d[i + 1] = ink(g);
    d[i + 2] = ink(b);
    d[i + 3] = Math.round(a * (d[i + 3] / 255) * 255);
  }
  ctx.putImageData(img, 0, 0);
  return new Promise<Blob>((ok, ko) => cv.toBlob((b) => (b ? ok(b) : ko(new Error("Traitement impossible"))), "image/png"));
}

// --- Stockage (IndexedDB, base propre : vider le cache des données ne l'efface pas) ---
const BASE = "diagnostic-site-esquisses";
const MAGASIN = "esquisses";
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

export async function lireEsquisse(): Promise<EsquisseStockee | null> {
  try {
    return (await operation<EsquisseStockee | undefined>("readonly", (s) => s.get(CLE))) ?? null;
  } catch {
    return null;
  }
}

/** Rend faux si le navigateur refuse le stockage (navigation privée, quota). */
export async function ecrireEsquisse(e: EsquisseStockee): Promise<boolean> {
  try {
    await operation("readwrite", (s) => s.put(e, CLE));
    return true;
  } catch {
    return false;
  }
}

export async function effacerEsquisse(): Promise<void> {
  try {
    await operation("readwrite", (s) => s.delete(CLE));
  } catch {
    /* rien à effacer */
  }
}
