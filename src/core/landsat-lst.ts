// Température de surface mesurée par satellite (Landsat 8 et 9, Collection 2
// niveau 2, bande thermique ST_B10 « lwir11 »), via le catalogue STAC et le
// service de tuiles du Microsoft Planetary Computer (sans clé, CORS ouvert,
// vérifié le 29/11/2026 dans le navigateur de Cédric).
//
// C'est une mesure, pas une simulation : la température de la surface vue
// d'en haut (toits, chaussées, sols, houppiers) au passage du satellite, vers
// 10 h 20 heure solaire. Ni la température de l'air, ni le confort ressenti.
// Résolution : capteur thermique à 100 m, livré rééchantillonné à 30 m.
// Approche voisine de bat-verdict.fr (fiche microclimat), qui s'en sert pour
// valider la répartition spatiale de son modèle.

const PC = "https://planetarycomputer.microsoft.com/api";
const COLLECTION = "landsat-c2-l2";

/** Conversion officielle du niveau 2 : T(K) = 0,00341802 × DN + 149,0. */
export const dnVersC = (dn: number) => dn * 0.00341802 + 149.0 - 273.15;
export const cVersDn = (c: number) => (c + 273.15 - 149.0) / 0.00341802;

export interface SceneLandsat {
  id: string;
  date: Date;
  plateforme: string;
  /** Couverture nuageuse de la scène entière (%). */
  nuages: number;
}

export interface StatsLst {
  minC: number;
  maxC: number;
  moyenneC: number;
  p2C: number;
  p98C: number;
  pixels: number;
}

/**
 * Scènes d'été (juin à septembre) peu nuageuses des quatre dernières années
 * au-dessus du point, de la plus récente à la plus ancienne (6 au plus).
 */
export async function scenesEte(lat: number, lon: number): Promise<SceneLandsat[]> {
  const fin = new Date();
  const debut = new Date(Date.UTC(fin.getUTCFullYear() - 4, 5, 1));
  const corps = {
    collections: [COLLECTION],
    intersects: { type: "Point", coordinates: [lon, lat] },
    datetime: `${debut.toISOString().slice(0, 10)}/${fin.toISOString().slice(0, 10)}`,
    query: { "eo:cloud_cover": { lt: 10 }, platform: { in: ["landsat-8", "landsat-9"] } },
    sortby: [{ field: "datetime", direction: "desc" }],
    limit: 100,
  };
  const r = await fetch(`${PC}/stac/v1/search`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(corps),
    signal: AbortSignal.timeout(20_000),
  });
  if (!r.ok) throw new Error(`STAC ${r.status}`);
  const j = (await r.json()) as { features?: { id: string; properties: Record<string, unknown> }[] };
  return (j.features ?? [])
    .map((f) => ({ id: f.id, date: new Date(String(f.properties.datetime)), plateforme: String(f.properties.platform ?? "Landsat"), nuages: Number(f.properties["eo:cloud_cover"] ?? 0) }))
    .filter((s) => {
      const m = s.date.getUTCMonth();
      return m >= 5 && m <= 8;
    })
    .slice(0, 6);
}

/** Statistiques de la scène sur un polygone (anneau [lon, lat]). */
export async function statsLst(sceneId: string, anneau: [number, number][]): Promise<StatsLst> {
  const corps = { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [anneau] } };
  const r = await fetch(`${PC}/data/v1/item/statistics?collection=${COLLECTION}&item=${encodeURIComponent(sceneId)}&assets=lwir11&nodata=0&p=2&p=98`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(corps),
    signal: AbortSignal.timeout(25_000),
  });
  if (!r.ok) throw new Error(`statistiques ${r.status}`);
  const j = (await r.json()) as { properties?: { statistics?: Record<string, { min: number; max: number; mean: number; percentile_2: number; percentile_98: number; valid_pixels: number }> } };
  const s = Object.values(j.properties?.statistics ?? {})[0];
  if (!s || !s.valid_pixels) throw new Error("aucun pixel valide");
  const r1 = (v: number) => Math.round(dnVersC(v) * 10) / 10;
  return { minC: r1(s.min), maxC: r1(s.max), moyenneC: r1(s.mean), p2C: r1(s.percentile_2), p98C: r1(s.percentile_98), pixels: s.valid_pixels };
}

/** Palette du service de tuiles : bleu (frais) → jaune → rouge (chaud). */
export const PALETTE_LST = "rdylbu_r";
/** Couleurs approchées de cette palette, pour la légende (du plus frais au plus chaud). */
export const RAMPE_LST = ["#313695", "#4575b4", "#abd9e9", "#ffffbf", "#fdae61", "#d73027", "#a50026"];

/** Modèle d'URL de tuiles PNG (transparentes hors données), étalées entre deux températures. */
export function tuilesLst(sceneId: string, minC: number, maxC: number): string {
  return (
    `${PC}/data/v1/item/tiles/WebMercatorQuad/{z}/{x}/{y}@1x?collection=${COLLECTION}&item=${encodeURIComponent(sceneId)}` +
    `&assets=lwir11&nodata=0&format=png&colormap_name=${PALETTE_LST}&rescale=${Math.round(cVersDn(minC))},${Math.round(cVersDn(maxC))}`
  );
}

/** Date et heure légale française du passage, ex. « 29/06/2025 à 12 h 23 ». */
export function datePassage(d: Date): string {
  const f = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.day}/${p.month}/${p.year} à ${p.hour} h ${p.minute}`;
}
