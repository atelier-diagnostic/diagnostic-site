// Photographies aériennes anciennes de l'IGN (fonds de « Remonter le temps »),
// en tuiles WMTS de la Géoplateforme, sans clé.
//
// Couches par période plutôt que par année : les millésimes annuels sont
// départementaux (un tiers de la France par an), les périodes couvrent en
// principe tout le territoire. Les périodes anciennes ne sont pas encore
// complètes : seule 1950-1965 l'est (IGN, BD ORTHO® Historique). La présence
// au site est donc vérifiée tuile par tuile, et une période absente est
// déclarée « non couverte ici », jamais remplacée par une autre.
//
// Couches et jeux de tuiles (TileMatrixSet) relevés dans
// https://data.geopf.fr/annexes/ressources/wmts/orthohisto.xml (09/12/2026).

import maplibregl from "maplibre-gl";

export interface Millesime {
  id: string;
  titre: string;
  layer: string;
  format: "image/png" | "image/jpeg";
  /** Jeu de tuiles déclaré par la Géoplateforme pour cette couche. */
  tms: string;
  zoomMax: number;
  /** Noir et blanc (prises de vue panchromatiques). */
  gris?: boolean;
}

/** « actuelle » : BD ORTHO® courante, la photo du fond de carte habituel. */
export const MILLESIMES: Millesime[] = [
  { id: "actuelle", titre: "Actuelle", layer: "ORTHOIMAGERY.ORTHOPHOTOS", format: "image/jpeg", tms: "PM", zoomMax: 19 },
  { id: "2021-2023", titre: "2021-2023", layer: "ORTHOIMAGERY.ORTHOPHOTOS2021-2023", format: "image/jpeg", tms: "PM_6_19", zoomMax: 19 },
  { id: "2016-2020", titre: "2016-2020", layer: "ORTHOIMAGERY.ORTHOPHOTOS2016-2020", format: "image/jpeg", tms: "PM_6_19", zoomMax: 19 },
  { id: "2011-2015", titre: "2011-2015", layer: "ORTHOIMAGERY.ORTHOPHOTOS2011-2015", format: "image/jpeg", tms: "PM_6_18", zoomMax: 18 },
  { id: "2006-2010", titre: "2006-2010", layer: "ORTHOIMAGERY.ORTHOPHOTOS2006-2010", format: "image/jpeg", tms: "PM_6_18", zoomMax: 18 },
  { id: "2000-2005", titre: "2000-2005", layer: "ORTHOIMAGERY.ORTHOPHOTOS2000-2005", format: "image/jpeg", tms: "PM_6_18", zoomMax: 18 },
  { id: "1980-1995", titre: "1980-1995", layer: "ORTHOIMAGERY.ORTHOPHOTOS.1980-1995", format: "image/png", tms: "PM_3_18", zoomMax: 18 },
  { id: "1965-1980", titre: "1965-1980", layer: "ORTHOIMAGERY.ORTHOPHOTOS.1965-1980", format: "image/png", tms: "PM_3_18", zoomMax: 18 },
  { id: "1950-1965", titre: "1950-1965", layer: "ORTHOIMAGERY.ORTHOPHOTOS.1950-1965", format: "image/png", tms: "PM_0_18", zoomMax: 18, gris: true },
];
export const millesime = (id: string): Millesime => MILLESIMES.find((m) => m.id === id) ?? MILLESIMES[0];

export function tuilesMillesime(m: Millesime, tms = m.tms): string {
  return (
    "https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&STYLE=normal" +
    `&TILEMATRIXSET=${tms}&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&LAYER=${m.layer}&FORMAT=${m.format}`
  );
}

export type Couverture = "oui" | "non" | "inconnue";

function tuile(lat: number, lon: number, z: number): { x: number; y: number } {
  const n = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const r = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
  return { x, y };
}

/** Image entièrement transparente ou d'une seule teinte (tuile « vide » d'un service) ? */
async function tuileVide(b: Blob): Promise<boolean> {
  const img = await createImageBitmap(b);
  const c = document.createElement("canvas");
  c.width = 32;
  c.height = 32;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(img, 0, 0, 32, 32);
  const d = g.getImageData(0, 0, 32, 32).data;
  let opaques = 0;
  let min = 255, max = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 10) continue;
    opaques++;
    const v = d[i] + d[i + 1] + d[i + 2];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return opaques < 20 || max - min < 6;
}

/**
 * Le millésime couvre-t-il le site ? Une tuile au zoom 16 sur le point : absente
 * (404, 400) ou vide = non couvert ; réseau en échec = inconnu.
 * Rend aussi le jeu de tuiles qui répond (le déclaré, sinon « PM »).
 */
export async function sonderMillesime(m: Millesime, lat: number, lon: number): Promise<{ couverture: Couverture; tms: string }> {
  const { x, y } = tuile(lat, lon, 16);
  let reseau = false;
  for (const tms of m.tms === "PM" ? ["PM"] : [m.tms, "PM"]) {
    const url = tuilesMillesime(m, tms).replace("{z}", "16").replace("{x}", String(x)).replace("{y}", String(y));
    try {
      const r = await fetch(url);
      if (!r.ok) continue;
      const b = await r.blob();
      if (!b.type.startsWith("image/")) continue;
      return { couverture: (await tuileVide(b)) ? "non" : "oui", tms };
    } catch {
      reseau = true;
    }
  }
  return { couverture: reseau ? "inconnue" : "non", tms: m.tms };
}

// --- Rideau de comparaison -------------------------------------------------------

export interface Rideau {
  /** Montre `m` à gauche du rideau (tuiles déjà résolues), libellés des deux côtés. */
  ouvrir(tuiles: string, zoomMax: number, gauche: string, droite: string, gris: boolean): void;
  fermer(): void;
  setDroite(libelle: string): void;
  ouvert(): boolean;
}

/**
 * Seconde carte, posée sur la première et découpée à gauche du rideau : elle
 * ne contient que la photo ancienne et suit la caméra de la carte principale.
 * À droite, la carte principale telle qu'elle est (photo actuelle, couches).
 */
export function creerRideau(principale: maplibregl.Map): Rideau {
  const boite = document.createElement("div");
  boite.className = "at-rideau";
  boite.hidden = true;
  boite.innerHTML = `
    <div class="at-rideau-carte"></div>
    <div class="at-rideau-poignee" role="slider" aria-label="Position du rideau" tabindex="0" aria-valuemin="0" aria-valuemax="100" aria-valuenow="50"><span></span></div>
    <span class="at-rideau-etiq at-rideau-g"></span>
    <span class="at-rideau-etiq at-rideau-d"></span>`;
  // Juste après la carte principale : sous les boutons posés sur la carte.
  principale.getContainer().insertAdjacentElement("afterend", boite);
  const zone = boite.querySelector<HTMLElement>(".at-rideau-carte")!;
  const poignee = boite.querySelector<HTMLElement>(".at-rideau-poignee")!;
  const etiqG = boite.querySelector<HTMLElement>(".at-rideau-g")!;
  const etiqD = boite.querySelector<HTMLElement>(".at-rideau-d")!;
  let carte: maplibregl.Map | null = null;
  let pos = 0.5;

  const placer = () => {
    const p = `${(pos * 100).toFixed(2)}%`;
    zone.style.clipPath = `inset(0 calc(100% - ${p}) 0 0)`;
    poignee.style.left = p;
    poignee.setAttribute("aria-valuenow", String(Math.round(pos * 100)));
  };
  const suivre = () => {
    if (!carte) return;
    carte.jumpTo({ center: principale.getCenter(), zoom: principale.getZoom(), bearing: principale.getBearing(), pitch: principale.getPitch() });
  };
  principale.on("move", suivre);
  principale.on("resize", () => carte?.resize());

  // Glisser la poignée (souris, doigt) ; flèches au clavier.
  poignee.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    poignee.setPointerCapture(e.pointerId);
    const bouger = (ev: PointerEvent) => {
      const r = boite.getBoundingClientRect();
      pos = Math.min(0.98, Math.max(0.02, (ev.clientX - r.left) / r.width));
      placer();
    };
    const fin = () => {
      poignee.removeEventListener("pointermove", bouger);
      poignee.removeEventListener("pointerup", fin);
      poignee.removeEventListener("pointercancel", fin);
    };
    poignee.addEventListener("pointermove", bouger);
    poignee.addEventListener("pointerup", fin);
    poignee.addEventListener("pointercancel", fin);
  });
  poignee.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    pos = Math.min(0.98, Math.max(0.02, pos + (e.key === "ArrowLeft" ? -0.05 : 0.05)));
    placer();
  });

  return {
    ouvrir(tuiles, zoomMax, gauche, droite, gris) {
      etiqG.textContent = gauche;
      etiqD.textContent = droite;
      boite.hidden = false;
      placer();
      const style: maplibregl.StyleSpecification = {
        version: 8,
        sources: { ancienne: { type: "raster", tiles: [tuiles], tileSize: 256, maxzoom: zoomMax, attribution: "© IGN" } },
        layers: [
          { id: "fond", type: "background", paint: { "background-color": gris ? "#d9d8d4" : "#efeeea" } },
          { id: "ancienne", type: "raster", source: "ancienne", paint: { "raster-fade-duration": 0 } },
        ],
      };
      if (!carte) {
        carte = new maplibregl.Map({
          container: zone,
          style,
          interactive: false,
          attributionControl: false,
          center: principale.getCenter(),
          zoom: principale.getZoom(),
          bearing: principale.getBearing(),
          pitch: principale.getPitch(),
          fadeDuration: 0,
        });
      } else {
        carte.setStyle(style);
        carte.resize();
        suivre();
      }
    },
    fermer() {
      boite.hidden = true;
      carte?.remove();
      carte = null;
    },
    setDroite(libelle) {
      etiqD.textContent = libelle;
    },
    ouvert: () => !boite.hidden,
  };
}
