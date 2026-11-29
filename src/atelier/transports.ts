// Lignes et arrêts de transports en commun autour du site (OpenStreetMap,
// via Overpass et ses miroirs). Les tracés des lignes sont coupés au carré
// d'analyse ; couleur de la ligne si OSM la renseigne, sinon couleur du mode.

import { fetchJson } from "../api/client";
import { OVERPASS } from "../api/endpoints";

export type ModeTc = "metro" | "tram" | "train" | "bus";

export const COULEURS_MODES: Record<ModeTc, string> = {
  metro: "#1f5fb4",
  tram: "#2a8a3e",
  train: "#4a4a4f",
  bus: "#d07a12",
};
export const LIBELLES_MODES: Record<ModeTc, string> = { metro: "métro", tram: "tramway", train: "train", bus: "bus" };

interface Element {
  type: "node" | "way" | "relation";
  id: number;
  lat?: number;
  lon?: number;
  tags?: Record<string, string>;
  members?: { type: string; role: string; geometry?: { lat: number; lon: number }[] }[];
}

export interface BilanTc {
  geojson: GeoJSON.FeatureCollection;
  lignes: Record<ModeTc, string[]>;
  arrets: number;
}

function modeRoute(route?: string): ModeTc | null {
  if (route === "subway" || route === "light_rail") return "metro";
  if (route === "tram") return "tram";
  if (route === "train") return "train";
  if (route === "bus" || route === "trolleybus") return "bus";
  return null;
}

function modeArret(t: Record<string, string> = {}): ModeTc | null {
  if (t.railway === "subway_entrance" || t.station === "subway" || t.subway === "yes") return "metro";
  if (t.railway === "tram_stop" || t.tram === "yes") return "tram";
  if (t.railway === "station" || t.railway === "halt" || t.train === "yes") return "train";
  if (t.highway === "bus_stop" || t.bus === "yes") return "bus";
  return null;
}

const COULEUR_OK = /^#[0-9a-f]{6}$/i;

export async function chargerTransports(lat: number, lon: number, rayonM: number): Promise<BilanTc> {
  const r = Math.max(300, Math.min(rayonM * 1.2, 2000));
  const dLat = r / 110_540, dLon = r / (111_320 * Math.cos((lat * Math.PI) / 180));
  const s = lat - dLat, n = lat + dLat, w = lon - dLon, e = lon + dLon;
  const q = `[out:json][timeout:60];
relation["type"="route"]["route"~"^(bus|trolleybus|tram|subway|light_rail|train)$"](${s},${w},${n},${e})->.r;
.r out body geom(${s},${w},${n},${e});
(
  node["highway"="bus_stop"](${s},${w},${n},${e});
  node["railway"~"^(tram_stop|station|halt|subway_entrance)$"](${s},${w},${n},${e});
);
out body;`;
  const data = await fetchJson<{ elements: Element[] }>(`${OVERPASS}?data=${encodeURIComponent(q)}`, {
    cacheKey: "overpass:tc-atelier",
    ttlMs: 20 * 24 * 60 * 60 * 1000,
    timeoutMs: 75_000,
    retries: 2,
  });
  const features: GeoJSON.Feature[] = [];
  const lignes: Record<ModeTc, Set<string>> = { metro: new Set(), tram: new Set(), train: new Set(), bus: new Set() };
  const vus = new Set<string>();
  let arrets = 0;
  // Les métros, trams et trains d'abord : ils seront dessinés au-dessus des bus (ordre des entités).
  const rang: Record<ModeTc, number> = { bus: 0, train: 1, tram: 2, metro: 3 };
  const routes = data.elements
    .filter((el) => el.type === "relation")
    .map((el) => ({ el, mode: modeRoute(el.tags?.route) }))
    .filter((x): x is { el: Element; mode: ModeTc } => x.mode !== null)
    .sort((a, b) => rang[a.mode] - rang[b.mode]);
  for (const { el, mode } of routes) {
    const t = el.tags ?? {};
    const ref = t.ref ?? t.name ?? "";
    if (ref) lignes[mode].add(ref);
    // Une ligne aller et une ligne retour partagent la voie : un seul tracé par ligne et par tronçon.
    const couleur = COULEUR_OK.test(t.colour ?? "") ? t.colour! : COULEURS_MODES[mode];
    for (const m of el.members ?? []) {
      if (m.type !== "way" || !m.geometry || m.geometry.length < 2) continue;
      if (/platform|stop/.test(m.role)) continue;
      const cle = `${mode}|${ref}|${m.geometry[0].lat.toFixed(6)},${m.geometry[0].lon.toFixed(6)}|${m.geometry.length}`;
      const cleInverse = `${mode}|${ref}|${m.geometry[m.geometry.length - 1].lat.toFixed(6)},${m.geometry[m.geometry.length - 1].lon.toFixed(6)}|${m.geometry.length}`;
      if (vus.has(cle) || vus.has(cleInverse)) continue;
      vus.add(cle);
      features.push({
        type: "Feature",
        properties: { genre: "ligne", mode, ref, couleur, nom: t.name ?? "" },
        geometry: { type: "LineString", coordinates: m.geometry.filter((p) => p && Number.isFinite(p.lat)).map((p) => [p.lon, p.lat]) },
      });
    }
  }
  for (const el of data.elements) {
    if (el.type !== "node" || el.lat === undefined || el.lon === undefined) continue;
    const mode = modeArret(el.tags);
    if (!mode) continue;
    arrets++;
    features.push({
      type: "Feature",
      properties: { genre: "arret", mode, couleur: COULEURS_MODES[mode], nom: el.tags?.name ?? "" },
      geometry: { type: "Point", coordinates: [el.lon, el.lat] },
    });
  }
  const tri = (x: Set<string>) => [...x].sort((a, b) => a.localeCompare(b, "fr", { numeric: true }));
  return { geojson: { type: "FeatureCollection", features }, lignes: { metro: tri(lignes.metro), tram: tri(lignes.tram), train: tri(lignes.train), bus: tri(lignes.bus) }, arrets };
}
