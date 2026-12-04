// ---------------------------------------------------------------------------
// Points d'entrée des API publiques. Centralisés ici pour n'avoir qu'un
// seul endroit à corriger si une URL change.
//
// CORS :
//   - Open-Meteo, BAN, Overpass, tuiles IGN  -> appelables direct du navigateur.
//   - PVGIS  -> BLOQUE l'AJAX. Passer par PROXY_BASE (Cloudflare Worker).
//     Voir README §"Proxy PVGIS".
// ---------------------------------------------------------------------------

/** Base d'un éventuel proxy (Cloudflare Worker) pour les API sans CORS. */
export const PROXY_BASE = import.meta.env.VITE_PROXY_BASE ?? "";

/**
 * URL de la page héliodon historique (extrusion réelle des bâtiments, ombres
 * portées, orthophoto au sol, calque LiDAR HD) — bien plus aboutie visuellement
 * que l'aperçu 3D simplifié intégré au module Soleil. Le module s'y lie plutôt
 * que de dupliquer ce travail. À adapter si l'URL de déploiement change.
 */
export const LEGACY_HELIODON_URL =
  // Par défaut, l'héliodon est servi par ce même site (public/heliodon.html).
  import.meta.env.VITE_LEGACY_HELIODON_URL || `${import.meta.env.BASE_URL}heliodon.html`;

export const OPEN_METEO = {
  /** Archive/réanalyse ERA5 — normales, historique. */
  archive: "https://archive-api.open-meteo.com/v1/archive",
  /** Prévision (indice UV, court terme). */
  forecast: "https://api.open-meteo.com/v1/forecast",
  /** Projections climatiques CMIP6 descendues en résolution (scénarios). */
  climate: "https://climate-api.open-meteo.com/v1/climate",
};

/** Villes de référence du module Climat (classement, analogue), calculées
 * par le workflow « Référence climat des villes » et publiées sur la branche
 * « donnees » du dépôt. */
export const CLIMAT_REFERENCE_URL =
  "https://raw.githubusercontent.com/atelier-diagnostic/diagnostic-site/donnees/climat-reference.json";

/** Base Adresse Nationale — géocodage FR, servi par la Géoplateforme IGN.
 * Remplace api-adresse.data.gouv.fr (service transféré à l'IGN, ancien
 * domaine voué à disparaître). Mêmes paramètres et même réponse GeoJSON. */
export const BAN_SEARCH = "https://data.geopf.fr/geocodage/search";

/** Photon (komoot) — géocodeur OpenStreetMap, CORS ouvert, sans clé. Secours
 * quand la BAN ne répond pas (vérifié le 11/11/2026 : 0,6 s, CORS « * »). */
export const PHOTON_SEARCH = "https://photon.komoot.io/api/";
export const PHOTON_REVERSE = "https://photon.komoot.io/reverse";
/** Géocodage inverse BAN (adresse la plus proche d'un point). */
export const BAN_REVERSE = "https://data.geopf.fr/geocodage/reverse";

/** API Découpage administratif (DINUM) — code INSEE au point (CORS ouvert). */
export const GEO_API_COMMUNES = "https://geo.api.gouv.fr/communes";

/** Service altimétrique Géoplateforme (RGE ALTI). */
export const IGN_ALTI =
  "https://data.geopf.fr/altimetrie/1.0/calcul/alti/rest/elevation.json";

/** WMTS IGN (tuiles libres, sans clé). */
export const IGN_WMTS =
  "https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0" +
  "&STYLE=normal&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}" +
  "&LAYER={layer}&FORMAT={format}";

export const IGN_LAYERS = {
  plan: { layer: "GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2", format: "image/png" },
  ortho: { layer: "ORTHOIMAGERY.ORTHOPHOTOS", format: "image/jpeg" },
};

/** Overpass (OSM) — trame verte/bleue, morphologie urbaine. */
export const OVERPASS = "https://overpass-api.de/api/interpreter";

/** Miroir Overpass interrogé en parallèle du serveur principal. Testé le
 * 11/11/2026 : maps.mail.ru répond (CORS ouvert) ; private.coffee et
 * kumi.systems ne répondaient plus (délai dépassé), retirés. */
export const OVERPASS_MIRRORS = ["https://maps.mail.ru/osm/tools/overpass/api/interpreter"];

/**
 * WMS Géoplateforme (GetMap) — image orthophoto centrée sur un point, utilisée
 * comme texture de sol dans l'héliodon 3D. `sizeM` = côté du carré (mètres).
 */
export function ignWmsOrthoImage(
  lat: number,
  lon: number,
  sizeM: number,
  pixels = 512,
): string {
  const R = 6378137;
  const x = R * (lon * Math.PI) / 180;
  const y = R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  const half = sizeM / 2;
  const bbox = [x - half, y - half, x + half, y + half].join(",");
  return (
    `https://data.geopf.fr/wms-r/wms?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap` +
    `&LAYERS=ORTHOIMAGERY.ORTHOPHOTOS&STYLES=&CRS=EPSG:3857&BBOX=${bbox}` +
    `&WIDTH=${pixels}&HEIGHT=${pixels}&FORMAT=image/jpeg`
  );
}

/**
 * WFS Géoplateforme — Parcellaire Express (PCI), couche parcelles cadastrales.
 * Typename et attributs (contenance, section, numero, code_com) confirmés au
 * moment de l'écriture. Schéma stable depuis plusieurs années, mais en cas de
 * changement le module cadastre dégrade sur "parcelle non disponible" plutôt
 * que d'afficher une donnée fausse.
 */
export function ignWfsParcelles(bbox: {
  minLat: number;
  minLon: number;
  maxLat: number;
  maxLon: number;
}): string {
  const { minLat, minLon, maxLat, maxLon } = bbox;
  return (
    `https://data.geopf.fr/wfs/ows?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature` +
    `&TYPENAMES=CADASTRALPARCELS.PARCELLAIRE_EXPRESS:parcelle&OUTPUTFORMAT=application/json` +
    `&SRSNAME=EPSG:4326` +
    // Ordre lon,lat avec « EPSG:4326 » (même constat que pour les bâtiments).
    `&BBOX=${minLon},${minLat},${maxLon},${maxLat},EPSG:4326`
  );
}

/**
 * API Carto — module Cadastre (parcelles PCI, sans clé). Recherche par commune,
 * section et numéro ; `com_abs` (commune absorbée, « 000 » par défaut) en option.
 */
export function apicartoParcelle(insee: string, section: string, numero: string, comAbs?: string): string {
  return (
    `https://apicarto.ign.fr/api/cadastre/parcelle?code_insee=${encodeURIComponent(insee)}` +
    `&section=${encodeURIComponent(section)}&numero=${encodeURIComponent(numero)}` +
    (comAbs ? `&com_abs=${encodeURIComponent(comAbs)}` : "")
  );
}

/** WMTS du cadastre (Parcellaire Express), pour la carte du diagnostic. */
export const IGN_CADASTRE_WMTS = { layer: "CADASTRALPARCELS.PARCELLAIRE_EXPRESS", format: "image/png" };

/**
 * WFS Géoplateforme — BD TOPO® bâtiments (avec attribut hauteur).
 * NB : le nom de couche ("BDTOPO_V3:batiment") et le nom d'attribut hauteur
 * sont ceux publiés au moment de l'écriture ; à vérifier au premier test
 * (GetCapabilities peut évoluer). En cas d'échec, le module Soleil bascule
 * automatiquement sur OSM (src/core/osm-buildings.ts).
 */
export function ignWfsBatiments(bbox: {
  minLat: number;
  minLon: number;
  maxLat: number;
  maxLon: number;
}): string {
  const { minLat, minLon, maxLat, maxLon } = bbox;
  return (
    `https://data.geopf.fr/wfs/ows?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature` +
    `&TYPENAMES=BDTOPO_V3:batiment&OUTPUTFORMAT=application/json&SRSNAME=EPSG:4326` +
    // Plafond explicite : le service tronque sinon à sa limite par défaut.
    `&COUNT=5000` +
    // Ordre lon,lat avec « EPSG:4326 » (lat,lon renvoie 0 bâtiment — vérifié le 11/11/2026).
    `&BBOX=${minLon},${minLat},${maxLon},${maxLat},EPSG:4326`
  );
}

/** PVGIS 5.3 (via proxy obligatoire). tool = "seriescalc" | "PVcalc" | ... */
export function pvgis(tool: string): string {
  const base = `https://re.jrc.ec.europa.eu/api/v5_3/${tool}`;
  return PROXY_BASE ? `${PROXY_BASE}?url=${encodeURIComponent(base)}` : base;
}

/**
 * API Carto — module Urbanisme (GPU : Géoportail de l'Urbanisme). Couches
 * confirmées : zone-urba, municipality, assiette-sup-s/l/p. Format : GET avec
 * geom=<GeoJSON géométrie> (Point ou Polygone), réponse GeoJSON.
 */
export const APICARTO_GPU_BASE = "https://apicarto.ign.fr/api/gpu";

export function gpuZoneUrba(geom: object): string {
  return `${APICARTO_GPU_BASE}/zone-urba?geom=${encodeURIComponent(JSON.stringify(geom))}`;
}
/**
 * Secours : mêmes données GPU (zonage, servitudes) servies par le WFS de la
 * Géoplateforme, sur une autre infrastructure qu'API Carto (vérifié le
 * 12/11/2026 : couches wfs_du:zone_urba et wfs_sup:assiette_sup_*, CORS « * »).
 * BBOX minuscule autour du point, ordre lon,lat avec « EPSG:4326 ».
 */
export function gpuWfsAtPoint(
  typeName: "wfs_du:zone_urba" | "wfs_sup:assiette_sup_s" | "wfs_sup:assiette_sup_l" | "wfs_sup:assiette_sup_p",
  lat: number,
  lon: number,
  halfSizeM = 2,
): string {
  const dLat = halfSizeM / 110_540;
  const dLon = halfSizeM / (111_320 * Math.cos((lat * Math.PI) / 180));
  return (
    "https://data.geopf.fr/wfs/ows?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature" +
    `&TYPENAMES=${typeName}&OUTPUTFORMAT=application/json&SRSNAME=EPSG:4326&COUNT=50` +
    `&BBOX=${(lon - dLon).toFixed(7)},${(lat - dLat).toFixed(7)},${(lon + dLon).toFixed(7)},${(lat + dLat).toFixed(7)},EPSG:4326`
  );
}

export function gpuMunicipality(insee: string): string {
  return `${APICARTO_GPU_BASE}/municipality?insee=${insee}`;
}
export function gpuSup(layer: "assiette-sup-s" | "assiette-sup-l" | "assiette-sup-p", geom: object): string {
  return `${APICARTO_GPU_BASE}/${layer}?geom=${encodeURIComponent(JSON.stringify(geom))}`;
}

/**
 * API Géorisques (BRGM). Endpoints confirmés : /rga (fiable, dédié), et
 * /resultats_rapport_risque (synthèse multi-risques en un appel — pratique
 * mais signalé instable par des utilisateurs de l'API sur certaines périodes ;
 * traité défensivement, voir reglementaire/fetch.ts).
 */
export const GEORISQUES_BASE = "https://georisques.gouv.fr/api/v1";

/** PPR naturels d'une commune (GASPAR). Paramètre en camelCase : `code_insee` y est ignoré (vérifié le 29/11/2026). */
export function georisquesPprnCommune(inseeCommune: string): string {
  return `${GEORISQUES_BASE}/gaspar/pprn?codeInsee=${encodeURIComponent(inseeCommune)}&pageSize=50`;
}
/** Détail d'un PPR : aléas, dates de prescription et d'approbation, lien vers la page de la préfecture. */
export function georisquesPprnDetail(idGaspar: string): string {
  return `${GEORISQUES_BASE}/gaspar/pprn/${encodeURIComponent(idGaspar)}`;
}
/** Cartographie des surfaces inondables des TRI au point (scénarios fréquent, moyen, rare). */
export function georisquesTriZonage(lat: number, lon: number): string {
  return `${GEORISQUES_BASE}/tri_zonage?latlon=${lon},${lat}`;
}
/** Pièce d'un document du Géoportail de l'Urbanisme (acte d'une servitude, règlement…). */
/** Liste des pièces d'un document d'urbanisme publié au GPU (nom, titre, rubrique). */
export function gpuFichiers(gpuDocId: string): string {
  return `https://www.geoportail-urbanisme.gouv.fr/api/document/${encodeURIComponent(gpuDocId)}/files`;
}

/** Carte du Géoportail de l'Urbanisme centrée sur un point. */
export function gpuCarte(lat: number, lon: number, zoom = 17): string {
  return `https://www.geoportail-urbanisme.gouv.fr/map/#tile=1&lon=${lon.toFixed(5)}&lat=${lat.toFixed(5)}&zoom=${zoom}`;
}

export function gpuFichier(gpuDocId: string, fichier: string): string {
  return `https://www.geoportail-urbanisme.gouv.fr/api/document/${encodeURIComponent(gpuDocId)}/files/${encodeURIComponent(fichier)}`;
}

export function georisquesRga(lat: number, lon: number): string {
  return `${GEORISQUES_BASE}/rga?latlon=${lon},${lat}`;
}
export function georisquesSynthese(lat: number, lon: number): string {
  return `${GEORISQUES_BASE}/resultats_rapport_risque?latlon=${lon},${lat}`;
}
export function georisquesCatnat(lat: number, lon: number, rayonM = 1000): string {
  // Paramètres vérifiés le 11/11/2026 : latlon=lon,lat + rayon (longitude/latitude → 400).
  // Renvoie les arrêtés des communes situées dans le rayon.
  return `${GEORISQUES_BASE}/gaspar/catnat?latlon=${lon},${lat}&rayon=${rayonM}&page_size=100`;
}

/**
 * API Carto — module Nature (zonages de protection : Natura 2000, ZNIEFF,
 * réserves, parcs). Couches confirmées par la doc IGN ; le SEGMENT D'URL de
 * chaque couche (ex. "natura-habitat" vs "sic") n'a pas pu être vérifié en
 * direct — à confirmer au premier test réel (voir note dans
 * nature/fetch.ts). Format : GET avec geom=<GeoJSON Point ou Polygone>.
 */
export const APICARTO_NATURE_BASE = "https://apicarto.ign.fr/api/nature";

export function natureLayerUrl(layer: string, geom: object): string {
  return `${APICARTO_NATURE_BASE}/${layer}?geom=${encodeURIComponent(JSON.stringify(geom))}`;
}

/**
 * Hub'Eau — API Piézométrie (BRGM/ADES). Sans clé, REST JSON. Recherche des
 * piézomètres par bbox, puis dernière mesure via chroniques (tri desc, size=1).
 * size=100 : l'API pagine (souvent 40+ stations dans un rayon de 15 km en
 * zone urbaine) et ne trie pas par distance — une page trop petite peut faire
 * rater une station plus proche et active au profit d'une plus lointaine et
 * à l'arrêt depuis des décennies (constaté en test).
 */
export const HUBEAU_PIEZO_BASE = "https://hubeau.eaufrance.fr/api/v1/niveaux_nappes";

export function hubeauStations(bbox: {
  minLat: number;
  minLon: number;
  maxLat: number;
  maxLon: number;
}): string {
  const { minLat, minLon, maxLat, maxLon } = bbox;
  return `${HUBEAU_PIEZO_BASE}/stations?bbox=${minLon},${minLat},${maxLon},${maxLat}&size=100&format=json`;
}
export function hubeauDerniereMesure(codeBss: string): string {
  return `${HUBEAU_PIEZO_BASE}/chroniques?code_bss=${encodeURIComponent(codeBss)}&sort=desc&size=1&format=json`;
}
