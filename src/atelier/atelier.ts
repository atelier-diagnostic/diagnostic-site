// Atelier cartographique : carte pleine page (MapLibre, 2D et 3D) et menu des
// couches à gauche, chacune avec son interrupteur et sa réglette d'opacité.
// Chargé à la demande (import dynamique) : MapLibre pèse ~1 Mo.
//
// Reprend la vue 3D du Diagnostic (bâtiments BD TOPO, ombres portées à date
// et heure légale) et ajoute les couches de contexte (cadastre, urbanisme,
// risques, nature, végétation).

import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { fetchJson } from "../api/client";
import { fetchBuildingsWithHeight, BUILDING_SOURCE_LABEL, type BuildingsResult } from "../core/buildings";
import { bboxAroundMeters } from "../core/geo";
import { attachPerimetrePanel } from "../ui/perimetre-panel";
import type { Perimetre } from "../core/perimetre";
import { disponibiliteLidar, texteDispoLidar, LIBELLE_DISPO_COURT } from "../core/lidar-dispo";
import type { SiteContext } from "../core/types";
import { fetchTrees, type ArbreOsm } from "../modules/soleil/fetch";
import { creerCoucheCourseSoleil } from "./course-soleil";
import { horizonsSite, type HorizonSite } from "./relief-horizon";
import { ombreRelief } from "../map3d/horizon-relief";
import { MILLESIMES, millesime as periodePhoto, tuilesMillesime, sonderMillesime, creerRideau, type Couverture } from "./photo-historique";
import { transmissionFeuillus, TRANSMISSION, BASE_HOUPPIER, type CarteEnsoleillement, type PasSoleil } from "../map3d/ensoleillement";
import { DEFAULT_HEIGHT_M, MAX_SHADOW_M, type ShadowBuilding } from "../map3d/shadows";
import type { ShadowRequest, ShadowResponse } from "../map3d/shadow-worker";
import { sunAtLegalTime, formatHour } from "../map3d/sun";
import {
  COUCHES, FAMILLES, FONDS, HAUTEURS, INCONNU, USAGES, USAGE_AUTRE, NEUTRE, COULEUR_PARCELLES, COSIA, PAS_CARROYAGE, tuilesCosia,
  type CoucheDef, type Fond, type MillesimeCosia,
  CLASSES_SOLEIL, EXAGERATIONS, PAS_COURBES,
} from "./couches";
import { calculerCourbes } from "./courbes";
import { calculerIsochrones, DUREES_MIN, COULEURS_ISO } from "./isochrones";
import { recenserEquipements, FONCTIONS } from "./equipements";
import { fetchPatrimoine } from "../core/patrimoine";

const CLE_REPLIEES = "atelier:themes-replies";
const CLE_VUES_REPLIEES = "atelier:vues-repliees";
import { enregistrerProtocoleRelief, statsRelief, tuilesRelief, ZOOM_MAX_RELIEF, type SourceAlt } from "./relief-dem";
import { enregistrerProduit, enProduit } from "./produit";
import { THEMES_IGN, SPRITE_PLAN_IGN, OPACITE, chargerStylePlanIgn, type ThemeIgn, type CoucheIgn } from "./fond-ign";
import { carroyage } from "./lambert93";
import { creerCoucheArbres3D, MAX_ARBRES } from "./arbres3d";
import { ombresArbres } from "./ombres-arbres";
import { creerCoucheCoupe3D } from "./coupe3d";
import { creerCoucheCanopee3D } from "./canopee3d";
import { creerCoucheBati3D, type BilanBati3D } from "./bati3d";
import { creerCoucheContours3D } from "./contours3d";
import {
  appliquerReleve, chargerCommerces, chargerParcelles, lineaireActif, recalerDansParcelles, ecrireReleve, FAMILLE, FAMILLES_COMMERCE, lireReleve, STATUTS, versCsv,
  type Commerce, type FamilleCommerce, type Releve, type StatutCommerce,
} from "./commerces";
import { pointInPolygon } from "../core/geo";
import {
  axeProbable, creerCoucheMaquette3D, ecrireMaquette, effacerMaquette, formatDe, lireMaquette, lireMaquetteStockee,
  placementLambert93, UNITES, uniteProbable, type MaquetteLue, type MaquetteStockee,
} from "./maquette3d";
import { chargerTransports, COULEURS_MODES, LIBELLES_MODES, type ModeTc } from "./transports";
import {
  ancresDepuisWorld, ancresProvisoires, carteVersPixel, coins as coinsEsquisse, ecrireEsquisse, effacerEsquisse, EXT_WORLD,
  lectureCalage, lireEsquisse, papierTransparent, preparerImage, similitude, translater, versMerc,
  type Ancre, type EsquisseStockee,
} from "./esquisse";
import { scenesEte, statsLst, tuilesLst, datePassage, RAMPE_LST, type SceneLandsat } from "../core/landsat-lst";
import { grilleSursol } from "../core/sursol-lidar";
import { analyserCanopee, CLASSES_HAUTEUR, type CanopeeLidar } from "../core/canopee-lidar";
import { calculerProfil, dessinerProfil, vuAuDela, penteEn, profilCsv, distanceM, COULEURS_ECRAN, COULEURS_EXPORT, EXAGERATIONS_COUPE, type Profil, type ExagCoupe } from "./coupe";
import { FOCALES, FOCALE_DEFAUT, champVertical, lireVues, ecrireVues, vuesDeDepart, exporterVues, lireExport, type Vue } from "./vues";
import { brancherMiseEnPage, type ElementLegende } from "./mise-en-page";

type Coloration = "neutre" | "hauteur" | "usage";

export interface Atelier {
  setSite(ctx: SiteContext): Promise<void>;
  /** À appeler quand l'onglet redevient visible. */
  resize(): void;
}

interface Etat {
  actif: boolean;
  opacite: number;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

function cercle(lat: number, lon: number, r: number, n = 96): [number, number][] {
  const mLat = 110_540;
  const mLon = 111_320 * Math.cos((lat * Math.PI) / 180);
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = (i / n) * 2 * Math.PI;
    return [lon + (Math.sin(a) * r) / mLon, lat + (Math.cos(a) * r) / mLat] as [number, number];
  });
}

function repere(): HTMLElement {
  const el = document.createElement("div");
  el.className = "site-marker";
  el.innerHTML = `<svg viewBox="0 0 36 36" width="36" height="36" aria-hidden="true">
    <line x1="18" y1="1" x2="18" y2="11" /><line x1="18" y1="25" x2="18" y2="35" />
    <line x1="1" y1="18" x2="11" y2="18" /><line x1="25" y1="18" x2="35" y2="18" />
    <circle cx="18" cy="18" r="7" class="ring" /><circle cx="18" cy="18" r="3" class="dot" /></svg>`;
  return el;
}

function batiGeoJSON(data: BuildingsResult): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: data.buildings.map((b, i) => ({
      type: "Feature",
      id: i,
      geometry: {
        type: "Polygon",
        coordinates: [[...b.polygon.map((p) => [p.lon, p.lat]), [b.polygon[0].lon, b.polygon[0].lat]]],
      },
      properties: {
        h: b.heightM ?? DEFAULT_HEIGHT_M,
        connue: b.heightM !== null,
        usage: b.info?.usage ?? "",
        etages: b.info?.etages ?? null,
        logements: b.info?.logements ?? null,
      },
    })),
  };
}

/** Zones de végétation BD TOPO (WFS Géoplateforme), dans l'emprise. */
async function fetchVegetation(ctx: SiteContext, r: number): Promise<GeoJSON.FeatureCollection> {
  const b = bboxAroundMeters(ctx.lat, ctx.lon, r);
  const url =
    `https://data.geopf.fr/wfs/ows?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature` +
    `&TYPENAMES=BDTOPO_V3:zone_de_vegetation&OUTPUTFORMAT=application/json&SRSNAME=EPSG:4326&COUNT=3000` +
    `&BBOX=${b.minLon},${b.minLat},${b.maxLon},${b.maxLat},EPSG:4326`;
  return fetchJson<GeoJSON.FeatureCollection>(url, {
    cacheKey: "bdtopo:vegetation",
    ttlMs: 30 * 24 * 60 * 60 * 1000,
    timeoutMs: 30_000,
    retries: 2,
  });
}

/** WebGL disponible ? (désactivé si le navigateur a coupé l'accélération graphique). */
function webglDisponible(): boolean {
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    return false;
  }
}

export interface OptionsAtelier {
  /** Périmètre de projet choisi dans l'atelier : appliqué à tout l'outil (diagnostic compris). */
  onPerimetre?: (p: Perimetre | null) => Promise<void> | void;
}

export function createAtelier(root: HTMLElement, options: OptionsAtelier = {}): Atelier {
  const famillesRepliees = new Set<string>();
  try {
    for (const f of JSON.parse(localStorage.getItem(CLE_REPLIEES) ?? "[]") as string[]) famillesRepliees.add(f);
  } catch {
    /* rien de retenu */
  }
  let vuesRepliees = false;
  try {
    vuesRepliees = localStorage.getItem(CLE_VUES_REPLIEES) === "1";
  } catch {
    /* rien de retenu */
  }
  if (!webglDisponible()) {
    root.innerHTML = `<div class="at-sans-webgl"><div>
      <h2>La carte de l'atelier ne peut pas s'afficher</h2>
      <p>Le navigateur a désactivé l'accélération graphique (WebGL), nécessaire à la carte 2D et 3D.
      Cela arrive souvent après un plantage du moteur graphique du navigateur.</p>
      <ol>
        <li>Quittez complètement le navigateur, puis relancez-le.</li>
        <li>Si le problème persiste, dans Chrome : Réglages › Système › activez « Utiliser l'accélération graphique si disponible ».</li>
        <li>Contrôle : la page <code>chrome://gpu</code> doit indiquer « WebGL : Hardware accelerated ».</li>
      </ol>
      <p>L'onglet <a href="#diagnostic">Diagnostic</a> reste utilisable.</p>
    </div></div>`;
    return { setSite: async () => {}, resize: () => {} };
  }
  const etat = new Map<string, Etat>(COUCHES.map((c) => [c.id, { actif: c.active, opacite: c.opacite }]));
  let fond: Fond = "plan";
  let coloration: Coloration = "hauteur";
  let mode3d = false;
  /** Volumes du bâti en 3D : extrudés (hauteur BD TOPO, toit plat) ou mesurés (LiDAR HD : toits, pentes, décrochés). */
  let batiRendu: "extrude" | "lidar" | "plans" = "extrude";
  /** Emprises du bâti en plan : BD TOPO (hauteurs, usages) ou plan cadastral (aligné sur les parcelles). */
  let empriseBati: "bdtopo" | "cadastre" = "bdtopo";
  /** Heures de soleil au sol : ombres des bâtiments seuls, ou bâtiments et canopée LiDAR HD. */
  let arbresSoleil = true;
  try {
    if (localStorage.getItem("atelier:soleil-arbres") === "non") arbresSoleil = false;
  } catch {
    /* rien */
  }
  try {
    if (localStorage.getItem("atelier:emprise-bati") === "cadastre") empriseBati = "cadastre";
  } catch {
    /* rien */
  }
  try {
    const r = localStorage.getItem("atelier:bati-rendu");
    if (r === "lidar" || r === "plans") batiRendu = r;
  } catch {
    /* rien */
  }
  let rendu: "volume" | "canopee" | "point" = "volume";
  /** Facteur appliqué au diamètre des houppiers (réglage à l'œil, retenu). */
  let envergure = 1;
  try {
    envergure = Math.max(0.7, Math.min(1.6, Number(localStorage.getItem("atelier:envergure")) || 1));
  } catch {
    /* valeur par défaut */
  }
  /** Arbres tels que mesurés ou recensés, avant l'envergure. */
  let arbresBruts: { arbres: import("../modules/soleil/fetch").ArbreOsm[]; lat0: number; lon0: number } | null = null;
  let derniersArbres: { arbres: import("../modules/soleil/fetch").ArbreOsm[]; lat0: number; lon0: number } | null = null;
  let millesime: MillesimeCosia = "2021-2023";
  let pas: (typeof PAS_CARROYAGE)[number] = 100;
  let exag: (typeof EXAGERATIONS)[number] = 1.5;
  let pasCourbes: (typeof PAS_COURBES)[number] = "auto";
  let numerosCadastre = false;
  /** Aplat sur les parcelles cadastrées (contraste avec le domaine public non cadastré). */
  let aplatParcelles = false;
  /** Altitudes des courbes et des coupes : LiDAR HD (complété par le RGE ALTI) ou RGE ALTI seul. */
  let sourceAlt: SourceAlt = "lidar";
  /** Dernier texte d'état de la couche Relief (source réellement lue). */
  let texteRelief = "";
  /** Source des arbres : détectés dans le LiDAR HD, ou saisis dans OpenStreetMap. */
  let sourceArbres: "lidar" | "osm" = "lidar";
  /** Analyse LiDAR de la canopée, une par site (partagée par la canopée et les arbres). */
  let canopee: { ctx: SiteContext; p: Promise<CanopeeLidar> } | null = null;
  const canopeePour = (ctx: SiteContext) => {
    if (canopee?.ctx !== ctx) {
      // Progression affichée dans les couches qui l'attendent (le service LiDAR peut être lent sur un grand cercle).
      let fini = false;
      const p = analyserCanopee(ctx.lat, ctx.lon, ctx.radiusM ?? 150, (f, t) => {
        if (fini || site !== ctx) return;
        for (const id of ["canopee", "arbres"])
          if (etat.get(id)!.actif && (id === "canopee" || sourceArbres === "lidar")) etatCouche(id, `Lecture du LiDAR HD et de CoSIA : ${f} / ${t} tuiles…`);
      });
      p.finally(() => (fini = true)).catch(() => {});
      canopee = { ctx, p };
    }
    return canopee.p;
  };
  /** Bâtiments chargés (pour les coupes). */
  let dernierBati: GeoJSON.FeatureCollection | null = null;
  /** Bâtiments du site (pour les volumes LiDAR). */
  let dernierBatiData: BuildingsResult | null = null;
  /** Fond composé posé sur la photo aérienne (le fond opaque IGN s'efface). */
  let photoDessous = false;
  /** Réglages propres à la photo aérienne (0-1) : opacité sous le composé, couleurs, éclaircissement. */
  /** Réglages propres de la photo dessous, et opacité propre des noms du Plan IGN (29/11). */
  const photo = { opacite: 1, couleurs: 1, eclaircir: 0, noms: 1 };
  /** Photo aérienne : millésime affiché (« actuelle » ou une période ancienne) et période comparée au rideau. */
  let millesimePhoto = "actuelle";
  let comparerAvec = "";
  /** Couverture de chaque période au site courant, et jeu de tuiles qui répond. */
  const couvertures = new Map<string, { couverture: Couverture | "test"; tms: string }>();
  const themesIgn = new Map<ThemeIgn, boolean>(THEMES_IGN.map((t) => [t.id, t.actif]));
  let couchesIgn: CoucheIgn[] | null = null;

  // --- Gabarit ----------------------------------------------------------------
  const ligne = (c: CoucheDef) => {
    const e = etat.get(c.id)!;
    const extra =
      c.id === "fond"
        ? `<div class="segmented seg-sm" role="group" aria-label="Fond de carte">
            ${(Object.keys(FONDS) as Fond[]).map((k) => `<button type="button" data-fond="${k}" aria-pressed="${k === fond}">${FONDS[k].titre}</button>`).join("")}
          </div>
          <label class="at-select" title="Photographies aériennes de l'IGN : actuelle ou anciennes (fonds de « Remonter le temps »). Les périodes non couvertes au site sont signalées."><span>Photo</span>
            <select data-millesime aria-label="Date de la photo aérienne">${MILLESIMES.map((m) => `<option value="${m.id}">${m.titre}</option>`).join("")}</select></label>
          <label class="at-select" title="Rideau : la période choisie à gauche, la carte actuelle à droite ; faites glisser la poignée"><span>Rideau</span>
            <select data-rideau aria-label="Comparer avec une photo ancienne"><option value="">Sans comparaison</option>${MILLESIMES.filter((m) => m.id !== "actuelle").map((m) => `<option value="${m.id}">${m.titre}</option>`).join("")}</select></label>
          <p class="at-note" data-millesime-note hidden></p>
          <div class="at-photo-reglages" hidden>
            <label class="at-opacite" data-ligne-photo-opacite><span>Photo</span>
              <input type="range" data-photo="opacite" min="0" max="100" step="5" value="100" aria-label="Opacité de la photo aérienne"><output>100 %</output></label>
            <label class="at-opacite"><span>Couleurs</span>
              <input type="range" data-photo="couleurs" min="0" max="100" step="5" value="100" aria-label="Couleurs de la photo (0 : noir et blanc)"><output>100 %</output></label>
            <label class="at-opacite"><span>Éclaircir</span>
              <input type="range" data-photo="eclaircir" min="0" max="100" step="5" value="0" aria-label="Éclaircir la photo"><output>0 %</output></label>
          </div>
          <div class="at-themes-ign" hidden>
            <label class="at-chip at-chip-fort"><input type="checkbox" data-photo-dessous> Photo aérienne dessous</label>
            ${THEMES_IGN.map((t) => `<label class="at-chip"><input type="checkbox" data-theme-ign="${t.id}" ${t.actif ? "checked" : ""}> ${t.titre}</label>`).join("")}
            <label class="at-opacite at-opacite-noms" title="Opacité des noms (rues, lieux, quartiers), indépendante de celle du fond"><span>Noms</span>
              <input type="range" data-photo="noms" min="0" max="100" step="5" value="100" aria-label="Opacité des noms du Plan IGN"><output>100 %</output></label>
          </div>`
        : c.id === "cadastre"
          ? `<div class="segmented seg-sm" role="group" aria-label="Numéros de parcelle">
              <button type="button" data-numeros="non" aria-pressed="true">Traits seuls</button>
              <button type="button" data-numeros="oui" aria-pressed="false">Avec numéros</button>
            </div>
            <div class="segmented seg-sm" role="group" aria-label="Parcelles" title="Aplat sur les parcelles cadastrées : le domaine public non cadastré (voirie, places, quais) reste en blanc">
              <button type="button" data-parcelles="sans" aria-pressed="true">Sans aplat</button>
              <button type="button" data-parcelles="aplat" aria-pressed="false">Parcelles colorées</button>
            </div>`
        : c.id === "esquisse"
          ? `<div class="at-esq" data-esq>
              <p class="at-esq-vide" data-esq-vide>Aucune image. Croquis scanné, export de plan, capture : PNG, JPEG ou WebP, avec son fichier de géoréférencement s'il existe.</p>
              <p class="at-esq-nom" data-esq-nom hidden></p>
              <p class="at-note" data-esq-calage hidden></p>
              <div class="at-esq-actions">
                <button type="button" class="at-bouton" data-esq-action="importer">Importer une image…</button>
                <button type="button" class="at-bouton" data-esq-action="caler" hidden title="Cliquez un repère sur l'esquisse, puis sa position réelle sur la carte ; deux fois">Caler par 2 points</button>
                <button type="button" class="at-bouton" data-esq-action="ajuster" aria-pressed="false" hidden title="Poignées sur la carte : ① et ② tournent et mettent à l'échelle, ✥ déplace">Ajuster</button>
                <button type="button" class="at-bouton" data-esq-action="retirer" hidden>Retirer</button>
              </div>
              <label class="at-chip" data-esq-papier-ligne hidden title="Le blanc du papier devient transparent, les traits gardent leur couleur : un calque posé sur la carte"><input type="checkbox" data-esq-papier> Papier blanc transparent</label>
              <input type="file" data-esq-fichier hidden multiple accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp,.pgw,.pngw,.jgw,.jpgw,.jpegw,.wld,.wpw,.tfw">
            </div>`
        : c.id === "commerces"
          ? `<div class="at-com" data-com>
              <div class="segmented seg-sm" role="group" aria-label="Étiquettes des commerces">
                <button type="button" data-com-etiq="noms" aria-pressed="true">Noms</button>
                <button type="button" data-com-etiq="numeros" aria-pressed="false">Numéros</button>
                <button type="button" data-com-etiq="aucune" aria-pressed="false">Sans étiquette</button>
              </div>
              <div data-com-stats></div>
              <div class="at-esq-actions">
                <button type="button" class="at-bouton" data-com-action="ajouter" aria-pressed="false" title="Cliquez ensuite sur la carte l'emplacement du commerce absent des bases">Ajouter un commerce</button>
                <button type="button" class="at-bouton" data-com-action="csv">Exporter CSV</button>
                <button type="button" class="at-bouton" data-com-action="synthese" title="Tableau par famille : nombre, part, vacance (CSV pour Excel)">Synthèse CSV</button>
                <button type="button" class="at-bouton" data-com-action="geojson">GeoJSON</button>
              </div>
              <details class="at-com-liste" data-com-liste hidden><summary>Liste numérotée</summary><ol></ol></details>
            </div>`
        : c.id === "maquette"
          ? `<div class="at-esq" data-maq>
              <p class="at-esq-vide" data-maq-vide>Aucune maquette. OBJ, GLB ou glTF à données intégrées, exportés de SketchUp, Rhino, Revit, Archicad, Blender…</p>
              <p class="at-esq-nom" data-maq-nom hidden></p>
              <p class="at-note" data-maq-info hidden></p>
              <div class="at-maq-reglages" data-maq-reglages hidden>
                <label>Unité du fichier <select data-maq="unite">${UNITES.map((u) => `<option value="${u.m}">${u.libelle}</option>`).join("")}</select></label>
                <label>Axe vertical <select data-maq="axe"><option value="y">Y (glTF, SketchUp, Blender)</option><option value="z">Z (Rhino, Revit, Archicad)</option></select></label>
                <label class="at-maq-rot">Rotation <span><input type="range" min="-180" max="180" step="0.5" data-maq="rotation-curseur" aria-label="Rotation"><input type="number" step="0.5" data-maq="rotation" aria-label="Rotation en degrés"> °</span></label>
                <label>Hauteur sur le sol <span><input type="number" step="0.1" data-maq="decalage" aria-label="Hauteur sur le sol en mètres"> m</span></label>
                <label class="at-chip"><input type="checkbox" data-maq="neutre"> Teinte neutre</label>
                <label class="at-chip" title="Les bâtiments existants dont le centre est sous l'emprise de la maquette disparaissent du plan, des volumes, des ombres et de la coupe"><input type="checkbox" data-maq="masquer"> Masquer le bâti existant dessous</label>
              </div>
              <div class="at-esq-actions">
                <button type="button" class="at-bouton" data-maq-action="importer">Importer une maquette…</button>
                <button type="button" class="at-bouton" data-maq-action="placer" aria-pressed="false" hidden title="Cliquez sur la carte le point où poser le centre de la maquette">Placer</button>
                <button type="button" class="at-bouton" data-maq-action="deplacer" aria-pressed="false" hidden title="Poignée ✥ sur la carte : faites-la glisser">Déplacer</button>
                <button type="button" class="at-bouton" data-maq-action="retirer" hidden>Retirer</button>
              </div>
              <input type="file" data-maq-fichier hidden accept=".obj,.glb,.gltf">
            </div>`
        : c.id === "lst"
          ? `<label class="at-lst-scene"><span>Scène</span><select data-lst-scene disabled aria-label="Date de la scène Landsat"><option>à charger</option></select></label>
            <div class="at-lst-legende" data-lst-legende hidden></div>`
        : c.id === "cosia"
          ? `<div class="segmented seg-sm" role="group" aria-label="Millésime CoSIA">
              ${(Object.keys(COSIA) as MillesimeCosia[]).map((m) => `<button type="button" data-cosia="${m}" aria-pressed="${m === millesime}">${m}</button>`).join("")}
            </div>`
        : c.id === "arbres"
          ? `<div class="segmented seg-sm" role="group" aria-label="Source des arbres">
              <button type="button" data-arbres-src="lidar" aria-pressed="true">LiDAR HD</button>
              <button type="button" data-arbres-src="osm" aria-pressed="false">OpenStreetMap</button>
            </div>
            <div class="segmented seg-sm" role="group" aria-label="Rendu des arbres">
              <button type="button" data-rendu="volume" aria-pressed="true" title="Un volume par arbre, port selon les proportions mesurées">Arbres</button>
              <button type="button" data-rendu="canopee" aria-pressed="false" title="Surface de la canopée mesurée par le LiDAR HD, en volume : masses boisées et houppiers jointifs">Canopée</button>
              <button type="button" data-rendu="point" aria-pressed="false">Point</button>
            </div>
            <label class="at-envergure" title="Ajuste le diamètre des houppiers (arbres LiDAR, et OSM quand il est renseigné), pour les caler à l'œil sur la photo aérienne. Agit sur la 3D, les ombres et la coupe.">
              <span>Envergure</span>
              <input type="range" data-envergure min="70" max="160" step="5" value="${Math.round(envergure * 100)}" aria-label="Envergure des houppiers">
              <output>×${envergure.toLocaleString("fr-FR", { minimumFractionDigits: 2 })}</output>
            </label>`
        : c.produit
          ? `<div class="segmented seg-sm" role="group" aria-label="Mode de fusion">
              <button type="button" data-produit="${c.id}" data-fusion="produit" aria-pressed="true">Produit</button>
              <button type="button" data-produit="${c.id}" data-fusion="normal" aria-pressed="false">Normal</button>
            </div>`
        : c.id === "relief"
          ? `<div class="segmented seg-sm" role="group" aria-label="Exagération du relief en 3D">
              ${EXAGERATIONS.map((v) => `<button type="button" data-exag="${v}" aria-pressed="${v === exag}">×${String(v).replace(".", ",")}</button>`).join("")}
            </div>
            <div class="segmented seg-sm" role="group" aria-label="Source des altitudes">
              <button type="button" data-alt="lidar" aria-pressed="${sourceAlt === "lidar"}">LiDAR HD 50 cm</button>
              <button type="button" data-alt="rgealti" aria-pressed="${sourceAlt === "rgealti"}">RGE ALTI 1 m</button>
            </div>`
        : c.id === "courbes"
          ? `<div class="segmented seg-sm" role="group" aria-label="Équidistance des courbes">
              ${PAS_COURBES.map((v) => `<button type="button" data-courbes="${v}" aria-pressed="${v === pasCourbes}">${v === "auto" ? "Auto" : `${v} m`}</button>`).join("")}
            </div>
            <div class="segmented seg-sm" role="group" aria-label="Source des altitudes">
              <button type="button" data-alt="lidar" aria-pressed="true">LiDAR HD 50 cm</button>
              <button type="button" data-alt="rgealti" aria-pressed="false">RGE ALTI 1 m</button>
            </div>`
        : c.id === "carroyage"
          ? `<div class="segmented seg-sm" role="group" aria-label="Pas du carroyage">
              ${PAS_CARROYAGE.map((v) => `<button type="button" data-pas="${v}" aria-pressed="${v === pas}">${v} m</button>`).join("")}
            </div>`
        : c.id === "bati"
          ? `<div class="segmented seg-sm" role="group" aria-label="Coloration des bâtiments">
              <button type="button" data-colo="neutre" aria-pressed="false">Neutre</button>
              <button type="button" data-colo="hauteur" aria-pressed="true">Hauteur</button>
              <button type="button" data-colo="usage" aria-pressed="false">Usage</button>
              <button type="button" disabled title="L'année de construction n'est pas publiée dans la BD TOPO">Époque</button>
            </div>
            <div class="segmented seg-sm" role="group" aria-label="Volumes du bâti en 3D" title="En vue 3D : volumes extrudés à la hauteur BD TOPO (toit plat), ou volumes mesurés par le LiDAR HD (toits en pente, décrochés, édicules)">
              <button type="button" data-bati-rendu="extrude" aria-pressed="${batiRendu === "extrude"}">Extrudés</button>
              <button type="button" data-bati-rendu="lidar" aria-pressed="${batiRendu === "lidar"}" title="Dessus du LiDAR pixel par pixel">LiDAR brut</button>
              <button type="button" data-bati-rendu="plans" aria-pressed="${batiRendu === "plans"}" title="Toits reconstruits en pans plans à partir du LiDAR (façon LoD2)">Pans plans</button>
            </div>
            <div class="segmented seg-sm" role="group" aria-label="Emprises du bâti en plan" title="En plan : emprises BD TOPO (porteuses des hauteurs et des usages) ou emprises du plan cadastral, exactement calées sur les parcelles (à partir du zoom 17, teinte neutre). Les deux sources diffèrent souvent d'un demi-mètre à deux mètres.">
              <button type="button" data-emprise-bati="bdtopo" aria-pressed="${empriseBati === "bdtopo"}">Emprises BD TOPO</button>
              <button type="button" data-emprise-bati="cadastre" aria-pressed="${empriseBati === "cadastre"}">Emprises du cadastre</button>
            </div>
            <div class="at-legende" data-legende-bati></div>
            <p class="at-note" data-bati-source></p>
            <p class="at-note" data-bati-lidar hidden></p>`
          : c.id === "ensoleillement"
            ? `<div class="segmented seg-sm" role="group" aria-label="Obstacles pris en compte" title="Bâti seul : ombres des bâtiments BD TOPO. Bâti et arbres : s'y ajoutent les houppiers mesurés par le LiDAR HD, là où il est publié, avec une transparence estimée selon l'essence et la saison.">
              <button type="button" data-soleil-arbres="non" aria-pressed="${!arbresSoleil}">Bâti seul</button>
              <button type="button" data-soleil-arbres="oui" aria-pressed="${arbresSoleil}">Bâti et arbres LiDAR</button>
            </div>
            <div class="at-legende">${CLASSES_SOLEIL.map((k) => `<span><i style="background:${k.couleur}"></i>${k.label}</span>`).join("")}</div>
            <p class="at-note" data-soleil-arbres-note></p>`
            : "";
    return `<div class="at-couche${e.actif ? " on" : ""}" data-couche="${c.id}">
      <label class="at-ligne">
        <span class="at-titre">${esc(c.titre)}<span class="at-source">${esc(c.source)}</span></span>
        <input type="checkbox" class="switch" ${e.actif ? "checked" : ""} aria-label="Afficher ${esc(c.titre)}">
      </label>
      <div class="at-reglages">
        ${extra}
        ${c.note ? `<p class="at-note">${esc(c.note)}</p>` : ""}
        ${c.legende ? `<details class="at-leg"><summary>Légende</summary><div class="at-leg-box"><img class="at-legende-img" alt="Légende : ${esc(c.titre)}" loading="lazy" src="${c.legende}" onerror="this.closest('details').remove()"></div></details>` : ""}
        <label class="at-opacite"><span>Opacité</span>
          <input type="range" min="0" max="100" step="5" value="${Math.round(e.opacite * 100)}" aria-label="Opacité de ${esc(c.titre)}">
          <output>${Math.round(e.opacite * 100)} %</output></label>
        <div class="at-etat" hidden></div>
      </div>
    </div>`;
  };

  root.innerHTML = `
    <aside class="at-panneau" aria-label="Couches">
      <div class="at-entete"><h2>Couches</h2><span class="at-compte"></span>
        <button type="button" class="icon-btn at-replier" aria-label="Replier le panneau" title="Replier le panneau">‹</button></div>
      <div class="at-site"></div>
      <section class="at-vues${vuesRepliees ? " repliee" : ""}" aria-label="Vues enregistrées">
        <div class="at-vues-entete">
          <h3><button type="button" class="at-vues-titre" aria-expanded="${!vuesRepliees}">
            <svg class="at-chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
            Vues<span class="at-vues-active"></span></button></h3>
          <button type="button" class="at-vues-plus" title="Enregistrer l'affichage actuel (couches, réglages, caméra 3D)">＋ Enregistrer</button>
          <button type="button" class="icon-btn at-vues-menu-btn" aria-label="Exporter, importer les vues" aria-haspopup="menu" aria-expanded="false">⋯</button>
          <div class="at-menu at-vues-menu" role="menu" hidden>
            <button type="button" role="menuitem" data-vues-action="exporter">Exporter les vues (fichier)</button>
            <button type="button" role="menuitem" data-vues-action="importer">Importer des vues…</button>
            <button type="button" role="menuitem" data-vues-action="depart">Ajouter les vues de départ</button>
          </div>
        </div>
        <form class="at-vues-form" hidden>
          <input type="text" maxlength="40" placeholder="Nom de la vue" aria-label="Nom de la vue" required>
          <button type="submit">OK</button>
          <button type="button" data-vues-annuler>Annuler</button>
        </form>
        <div class="at-vues-liste"></div>
        <div class="at-menu at-vue-menu" role="menu" hidden>
          <button type="button" role="menuitem" data-vue-action="maj">Remplacer par l'affichage actuel</button>
          <button type="button" role="menuitem" data-vue-action="renommer">Renommer</button>
          <button type="button" role="menuitem" data-vue-action="gauche">Déplacer avant</button>
          <button type="button" role="menuitem" data-vue-action="supprimer">Supprimer</button>
        </div>
        <p class="at-vues-msg" aria-live="polite" hidden></p>
        <input type="file" class="at-vues-fichier" accept=".json,application/json" hidden>
      </section>
      <div class="at-familles">
        ${FAMILLES.map(
          (f) =>
            `<section class="at-famille${famillesRepliees.has(f) ? " repliee" : ""}" data-famille="${f}">
              <h3><button type="button" class="at-famille-btn" aria-expanded="${!famillesRepliees.has(f)}">
                <svg class="at-chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
                <span>${f}</span>${f === "LiDAR HD" ? `<span class="at-lidar-pastille" data-lidar-pastille hidden></span>` : ""}<span class="at-famille-n"></span>
              </button></h3>
              <div class="at-famille-corps">${f === "Repères" ? `<div data-at-perimetre></div>` : ""}${f === "LiDAR HD" ? `<p class="at-lidar-dispo" data-lidar-dispo>Disponibilité du LiDAR HD : recherchez une adresse.</p>` : ""}${COUCHES.filter((c) => c.famille === f).map(ligne).join("")}</div>
            </section>`,
        ).join("")}
      </div>
      <p class="at-sources">Sources : IGN (Plan, BD ORTHO®, BD TOPO®, Parcellaire Express), Géoportail de
        l'Urbanisme, Géorisques, INPN, OpenStreetMap.</p>
    </aside>
    <div class="at-carte">
      <div class="at-canvas"></div>
      <button type="button" class="at-ouvrir icon-btn" aria-label="Afficher les couches" title="Afficher les couches">☰</button>
      <div class="at-barre">
        <div class="segmented at-mode" role="group" aria-label="Vue">
          <button type="button" data-mode="2d" aria-pressed="true">2D</button>
          <button type="button" data-mode="3d" aria-pressed="false">3D</button>
        </div>
        <div class="at-focale" hidden>
          <button type="button" class="at-outil at-focale-btn" aria-expanded="false" title="Focale de la caméra (équivalent 24 × 36) : courte pour accentuer la profondeur, longue pour aplatir la perspective">
            <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="8" cy="8" r="2" fill="currentColor"/></svg>
            <span>${FOCALE_DEFAUT} mm</span>
          </button>
          <input type="range" class="at-focale-reglette" hidden min="0" max="${FOCALES.length - 1}" step="1" value="${FOCALES.indexOf(FOCALE_DEFAUT)}" aria-label="Focale de la vue 3D">
        </div>
        <button type="button" class="at-outil at-coupe-btn" aria-pressed="false" title="Coupe de terrain : cliquez deux points sur la carte">
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 12.5 5 7l3 3 2.5-4 4 6.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round"/><path d="M1.5 14.5h13" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
          <span>Coupe</span>
        </button>
        <button type="button" class="at-outil at-maquette-btn" title="Maquette d'étude : le plan composé ici, plaqué sur le relief, découpé en bloc carré ou rond, avec le bâti et les arbres en volumes ; export PNG">
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 6.2 8 3l6 3.2-6 3.2z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M2 6.2v3.6L8 13l6-3.2V6.2M8 9.4V13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>
          <span>Maquette</span>
        </button>
      </div>
      <div class="at-coupe-aide" hidden>Cliquez le point A <span class="at-note">· Échap pour annuler</span></div>
      <div class="at-coupe-aide at-esq-aide" hidden><span data-esq-aide-texte></span> <span class="at-note">· Échap pour annuler</span></div>
      <section class="at-coupe" aria-label="Coupe de terrain" hidden>
        <div class="at-coupe-entete">
          <h3>Coupe A–B</h3>
          <div class="segmented seg-sm" role="group" aria-label="Source des altitudes">
            <button type="button" data-alt="lidar" aria-pressed="true">LiDAR HD</button>
            <button type="button" data-alt="rgealti" aria-pressed="false">RGE ALTI</button>
          </div>
          <div class="segmented seg-sm" role="group" aria-label="Exagération verticale">
            ${EXAGERATIONS_COUPE.map((v) => `<button type="button" data-coupe-exag="${v}" aria-pressed="${v === "auto"}">${v === "auto" ? "Auto" : `×${v}`}</button>`).join("")}
          </div>
          <label class="at-chip"><input type="checkbox" data-coupe-bati checked> Bâti coupé</label>
          <label class="at-chip" title="Sursol mesuré par le LiDAR HD (MNS) : arbres, haies, végétation haute… le long du trait"><input type="checkbox" data-coupe-sursol checked> Végétation LiDAR</label>
          <div class="segmented seg-sm" role="group" aria-label="Vue au-delà du plan de coupe" title="Bâti et arbres vus au-delà du plan de coupe, en élévation">
            <span class="seg-titre">Au-delà</span>
            ${[0, 15, 30, 60].map((v) => `<button type="button" data-coupe-prof="${v}" aria-pressed="${v === 30}">${v ? `${v} m` : "—"}</button>`).join("")}
          </div>
          <button type="button" class="at-lien" data-coupe-inverser title="Inverser A et B : regarder de l'autre côté du plan de coupe">⇄ <span class="at-coupe-regard"></span></button>
          <span class="at-coupe-actions">
            <button type="button" class="at-lien" data-coupe-perspective title="Coupe perspective : la ville vue au-delà du plan, en 3D au trait">Perspective</button>
            <button type="button" class="at-lien" data-coupe-export="svg" title="Profil en SVG (vectoriel, pour la mise en page)">SVG</button>
            <button type="button" class="at-lien" data-coupe-export="csv" title="Distances et altitudes (tableur)">CSV</button>
            <button type="button" class="at-lien" data-coupe-nouvelle>Nouvelle</button>
            <button type="button" class="icon-btn" data-coupe-reduire aria-label="Réduire le profil" aria-expanded="true" title="Réduire / déplier le profil">–</button>
            <button type="button" class="icon-btn" data-coupe-fermer aria-label="Fermer la coupe">×</button>
          </span>
        </div>
        <div class="at-coupe-poignee" title="Glisser pour agrandir le profil" aria-hidden="true"></div>
        <div class="at-coupe-chiffres"></div>
        <div class="at-coupe-profil"><div class="at-coupe-bulle" hidden></div></div>
        <p class="at-note at-coupe-source"></p>
      </section>
      <div class="m3d-panel m3d-sun at-soleil" hidden>
        <div class="m3d-sun-row">
          <input type="date" class="m3d-date" aria-label="Date">
          <span class="m3d-presets">
            <button type="button" data-md="12-21">21 déc.</button>
            <button type="button" data-md="03-20">21 mars</button>
            <button type="button" data-md="06-21">21 juin</button>
          </span>
        </div>
        <input type="range" class="m3d-hour" min="5" max="22" step="0.25" value="14" aria-label="Heure légale">
        <p class="m3d-sun-info" aria-live="polite"></p>
      </div>
      <div class="at-vide" hidden>
        <p>Lancez d'abord une analyse dans l'onglet <a href="#diagnostic">Diagnostic</a> :
        l'atelier reprend son site et son périmètre.</p>
      </div>
    </div>`;

  const q = <T extends HTMLElement>(s: string) => root.querySelector<T>(s)!;
  const canvasEl = q<HTMLElement>(".at-canvas");
  const dateInput = q<HTMLInputElement>(".m3d-date");
  const hourInput = q<HTMLInputElement>(".m3d-hour");
  const sunInfo = q<HTMLElement>(".m3d-sun-info");
  const soleilPanel = q<HTMLElement>(".at-soleil");
  const vide = q<HTMLElement>(".at-vide");
  dateInput.value = today();

  // Panneau repliable (fermé par défaut sur téléphone).
  const setPanneau = (ouvert: boolean) => root.classList.toggle("panneau-ferme", !ouvert);
  setPanneau(!window.matchMedia("(max-width: 800px)").matches);
  q<HTMLButtonElement>(".at-replier").addEventListener("click", () => {
    setPanneau(false);
    setTimeout(() => map.resize(), 220);
  });
  q<HTMLButtonElement>(".at-ouvrir").addEventListener("click", () => {
    setPanneau(true);
    setTimeout(() => map.resize(), 220);
  });

  // --- Carte -------------------------------------------------------------------
  const vecteur = (): maplibregl.GeoJSONSourceSpecification => ({ type: "geojson", data: { type: "FeatureCollection", features: [] } });
  const raster = (c: CoucheDef): maplibregl.LayerSpecification => ({
    id: c.id,
    type: "raster",
    source: c.id,
    layout: { visibility: etat.get(c.id)!.actif ? "visible" : "none" },
    paint: { "raster-opacity": etat.get(c.id)!.opacite, "raster-fade-duration": 150 },
  });
  const rasters = COUCHES.filter((c) => c.tuiles);

  enregistrerProtocoleRelief();
  enregistrerProduit();
  const map = new maplibregl.Map({
    container: canvasEl,
    style: {
      version: 8,
      // Polices des étiquettes (cotes des courbes) : celles des styles vectoriels de l'IGN.
      glyphs: "https://data.geopf.fr/annexes/ressources/vectorTiles/fonts/{fontstack}/{range}.pbf",
      sources: {
        plan: { type: "raster", tiles: [FONDS.plan.tuiles], tileSize: 256, maxzoom: 19, attribution: "© IGN" },
        photo: { type: "raster", tiles: [FONDS.photo.tuiles], tileSize: 256, maxzoom: 19, attribution: "© IGN" },
        ...Object.fromEntries(
          // Ombrages LiDAR : en mode « produit » par défaut (ils assombrissent sans griser le fond).
          rasters.map((c) => [c.id, { type: "raster", tiles: [c.produit ? enProduit(c.tuiles!) : c.tuiles!], tileSize: 256, maxzoom: c.zoomMax ?? 20, attribution: c.source }]),
        ),
        bati: vecteur(),
        vegetation: vecteur(),
        arbres: vecteur(),
        ombres: vecteur(),
        "ombres-arbres": vecteur(),
        perimetre: vecteur(),
        "perimetre-projet": vecteur(),
        "perimetre-selection": vecteur(),
        tc: vecteur(),
        commerces: vecteur(),
        lineaire: vecteur(),
        carroyage: vecteur(),
        courbes: vecteur(),
        isochrones: vecteur(),
        equipements: vecteur(),
        patrimoine: vecteur(),
        coupe: vecteur(),
        // Deux sources pour les mêmes tuiles : MapLibre conseille de séparer terrain et ombrage.
        // Terrain jusqu'au zoom 15 (environ 3 m par pixel, assez pour le volume) ; ombrage au
        // zoom 14, plus doux : au mètre près, il dessine chaque talus et chaque mur.
        // Parcellaire Express en tuiles vectorielles (traits fins, numéros à la demande).
        pci: { type: "vector", tiles: ["https://data.geopf.fr/tms/1.0.0/PCI/{z}/{x}/{y}.pbf"], minzoom: 5, maxzoom: 19, attribution: "© IGN Parcellaire Express" },
        // Zoom maximal fixé à celui du LiDAR (une source ne change pas de maxzoom) ; en RGE ALTI, quelques tuiles de plus.
        dem: { type: "raster-dem", tiles: [tuilesRelief(sourceAlt)], tileSize: 256, encoding: "terrarium", maxzoom: ZOOM_MAX_RELIEF.lidar, attribution: "© IGN LiDAR HD, RGE ALTI®" },
        "dem-ombrage": { type: "raster-dem", tiles: [tuilesRelief(sourceAlt)], tileSize: 256, encoding: "terrarium", maxzoom: ZOOM_MAX_RELIEF.lidar - 1 },
      },
      // Pictogrammes du Plan IGN vectoriel (fond « Composé »).
      sprite: SPRITE_PLAN_IGN,
      layers: [
        { id: "fond-uni", type: "background", paint: { "background-color": "#efeeea" } },
        { id: "fond-plan", type: "raster", source: "plan", paint: { "raster-opacity": 0.7 } },
        { id: "fond-photo", type: "raster", source: "photo", layout: { visibility: "none" }, paint: { "raster-opacity": 0.7 } },
        {
          id: "relief",
          type: "hillshade",
          source: "dem-ombrage",
          layout: { visibility: "none" },
          paint: { "hillshade-exaggeration": 0.4, "hillshade-shadow-color": "#5b5246", "hillshade-highlight-color": "#fffdf8", "hillshade-accent-color": "#6e655a" },
        },
        ...rasters.filter((c) => c.id !== "cadastre").map(raster),
        {
          id: "isochrones",
          type: "fill",
          source: "isochrones",
          layout: { visibility: "none" },
          paint: { "fill-color": ["get", "couleur"], "fill-opacity": 0.35 },
        },
        {
          id: "isochrones-ligne",
          type: "line",
          source: "isochrones",
          layout: { visibility: "none", "line-join": "round" },
          paint: { "line-color": ["get", "couleur"], "line-width": 1.6, "line-dasharray": [4, 2] },
        },
        {
          id: "isochrones-cotes",
          type: "symbol",
          source: "isochrones",
          layout: {
            visibility: "none",
            "symbol-placement": "line",
            "symbol-spacing": 400,
            "text-field": ["get", "label"],
            "text-font": ["Source Sans Pro Regular"],
            "text-size": 11,
            "text-keep-upright": true,
          },
          paint: { "text-color": "#0b4f35", "text-halo-color": "rgba(255,255,255,0.9)", "text-halo-width": 1.5 },
        },
        { id: "vegetation", type: "fill", source: "vegetation", layout: { visibility: "none" }, paint: { "fill-color": "#5f9e4b", "fill-opacity": 0.5 } },
        { id: "ombres", type: "fill", source: "ombres", layout: { visibility: "none" }, paint: { "fill-color": "#1f2a44", "fill-opacity": 0.4 } },
        { id: "ombres-arbres", type: "fill", source: "ombres-arbres", layout: { visibility: "none" }, paint: { "fill-color": "#1f2a44", "fill-opacity": 0.32 } },
        // Heures de soleil au sol : image calculée, ajoutée au premier calcul (voir afficherEnsoleillement).
        // Aplat des parcelles (option) : ce qui reste blanc est le domaine
        // public non cadastré (voirie, places, quais, cours d'eau).
        {
          id: "cadastre-aplat",
          type: "fill",
          source: "pci",
          "source-layer": "parcelle",
          minzoom: 14,
          layout: { visibility: "none" },
          paint: { "fill-color": COULEUR_PARCELLES, "fill-opacity": 0.55 },
        },
        {
          id: "cadastre",
          type: "line",
          source: "pci",
          "source-layer": "parcelle",
          minzoom: 15,
          paint: { "line-color": "#2b2b2e", "line-opacity": 0.8, "line-width": ["interpolate", ["linear"], ["zoom"], 15, 0.25, 17, 0.5, 19, 0.9] },
        },
        {
          id: "cadastre-numeros",
          type: "symbol",
          source: "pci",
          "source-layer": "localisant",
          minzoom: 17,
          layout: {
            visibility: "none",
            "text-field": ["to-string", ["to-number", ["get", "numero"], 0]],
            "text-font": ["Source Sans Pro Regular"],
            "text-size": 9.5,
            "text-allow-overlap": false,
          },
          paint: { "text-color": "#46464a", "text-halo-color": "rgba(255,255,255,0.85)", "text-halo-width": 1 },
        },
        { id: "bati-2d", type: "fill", source: "bati", paint: { "fill-color": NEUTRE, "fill-opacity": 1, "fill-outline-color": "rgba(60,60,60,0.45)" } },
        {
          id: "bati-cadastre",
          type: "fill",
          source: "pci",
          "source-layer": "batiment",
          minzoom: 17,
          layout: { visibility: "none" },
          paint: { "fill-color": NEUTRE, "fill-opacity": 1, "fill-outline-color": "rgba(60,60,60,0.45)" },
        },
        {
          id: "bati-3d",
          type: "fill-extrusion",
          source: "bati",
          layout: { visibility: "none" },
          paint: { "fill-extrusion-color": NEUTRE, "fill-extrusion-height": ["get", "h"], "fill-extrusion-opacity": 1, "fill-extrusion-vertical-gradient": false },
        },
        {
          id: "arbres",
          type: "circle",
          source: "arbres",
          paint: {
            "circle-color": ["case", ["get", "resineux"], "#2b5a38", "#74a548"],
            "circle-opacity": 0.85,
            "circle-stroke-color": "#ffffff",
            "circle-stroke-width": 1,
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 14, 1.5, 17, 4, 19, 9],
          },
        },
        // Patrimoine : du plus étendu (dessous) au plus précis (dessus).
        { id: "patrimoine-spr", type: "fill", source: "patrimoine", filter: ["==", ["get", "genre"], "spr"], layout: { visibility: "none" }, paint: { "fill-color": "#6b4fa8", "fill-opacity": 0.6 } },
        { id: "patrimoine-spr-ligne", type: "line", source: "patrimoine", filter: ["==", ["get", "genre"], "spr"], layout: { visibility: "none" }, paint: { "line-color": "#6b4fa8", "line-width": 1.6 } },
        { id: "patrimoine-sites", type: "fill", source: "patrimoine", filter: ["==", ["get", "genre"], "site"], layout: { visibility: "none" }, paint: { "fill-color": "#3d7a3a", "fill-opacity": 0.6 } },
        { id: "patrimoine-sites-ligne", type: "line", source: "patrimoine", filter: ["==", ["get", "genre"], "site"], layout: { visibility: "none" }, paint: { "line-color": "#3d7a3a", "line-width": 1.4 } },
        { id: "patrimoine-abords", type: "line", source: "patrimoine", filter: ["==", ["get", "genre"], "abords"], layout: { visibility: "none", "line-join": "round" }, paint: { "line-color": "#c4553f", "line-width": 1.1, "line-opacity": 0.65, "line-dasharray": [3, 2] } },
        { id: "patrimoine-mh", type: "fill", source: "patrimoine", filter: ["==", ["get", "genre"], "mh"], layout: { visibility: "none" }, paint: { "fill-color": "#9b2d20", "fill-opacity": 0.8, "fill-outline-color": "#6e1d14" } },
        {
          id: "patrimoine-noms",
          type: "symbol",
          source: "patrimoine",
          filter: ["==", ["get", "genre"], "mh"],
          minzoom: 15,
          layout: {
            visibility: "none",
            "text-field": ["get", "nom"],
            "text-font": ["Source Sans Pro Regular"],
            "text-size": 10.5,
            "text-max-width": 9,
            "text-offset": [0, 1.1],
            "text-optional": true,
          },
          paint: { "text-color": "#7a2318", "text-halo-color": "rgba(255,255,255,0.92)", "text-halo-width": 1.5 },
        },
        {
          id: "equipements",
          type: "circle",
          source: "equipements",
          layout: { visibility: "none" },
          paint: {
            "circle-color": ["get", "couleur"],
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 13, 3, 17, 6],
            "circle-stroke-color": "#ffffff",
            "circle-stroke-width": 1.2,
            "circle-opacity": 1,
          },
        },
        // Transports en commun : lignes (bus dessous), arrêts, numéros de ligne, noms d'arrêts.
        {
          id: "tc-lignes",
          type: "line",
          source: "tc",
          filter: ["==", ["get", "genre"], "ligne"],
          layout: { visibility: "none", "line-join": "round", "line-cap": "round" },
          paint: {
            "line-color": ["get", "couleur"],
            "line-width": ["match", ["get", "mode"], "bus", 2, "tram", 3, 3.5],
            "line-opacity": 0.9,
          },
        },
        {
          id: "tc-refs",
          type: "symbol",
          source: "tc",
          filter: ["all", ["==", ["get", "genre"], "ligne"], ["!=", ["get", "ref"], ""]],
          minzoom: 14,
          layout: {
            visibility: "none",
            "symbol-placement": "line",
            "symbol-spacing": 280,
            "text-field": ["get", "ref"],
            "text-font": ["Source Sans Pro Bold"],
            "text-size": 10.5,
            "text-allow-overlap": false,
          },
          paint: { "text-color": ["get", "couleur"], "text-halo-color": "rgba(255,255,255,0.95)", "text-halo-width": 2 },
        },
        {
          id: "tc-arrets",
          type: "circle",
          source: "tc",
          filter: ["==", ["get", "genre"], "arret"],
          layout: { visibility: "none" },
          paint: {
            "circle-color": "#ffffff",
            "circle-stroke-color": ["get", "couleur"],
            "circle-stroke-width": ["match", ["get", "mode"], "bus", 1.6, 2.4],
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 13, ["match", ["get", "mode"], "bus", 1.6, 3], 17, ["match", ["get", "mode"], "bus", 4, 6]],
          },
        },
        {
          id: "tc-noms",
          type: "symbol",
          source: "tc",
          filter: ["all", ["==", ["get", "genre"], "arret"], ["!=", ["get", "nom"], ""]],
          minzoom: 16,
          layout: {
            visibility: "none",
            "text-field": ["get", "nom"],
            "text-font": ["Source Sans Pro Regular"],
            "text-size": 9.5,
            "text-offset": [0, 1.1],
            "text-anchor": "top",
            "text-allow-overlap": false,
          },
          paint: { "text-color": "#3a3a3c", "text-halo-color": "rgba(255,255,255,0.9)", "text-halo-width": 1.2 },
        },
        {
          id: "lineaire-actif",
          type: "line",
          source: "lineaire",
          filter: ["!", ["get", "vacant"]],
          layout: { visibility: "none", "line-cap": "butt", "line-join": "miter" },
          paint: { "line-color": ["get", "couleur"], "line-width": ["interpolate", ["linear"], ["zoom"], 15, 2.5, 18, 6, 20, 9] },
        },
        {
          id: "lineaire-vacant",
          type: "line",
          source: "lineaire",
          filter: ["get", "vacant"],
          layout: { visibility: "none", "line-cap": "butt" },
          paint: { "line-color": "#8e8e93", "line-width": ["interpolate", ["linear"], ["zoom"], 15, 2.5, 18, 6, 20, 9], "line-dasharray": [1.2, 0.8] },
        },
        {
          id: "commerces-icones",
          type: "symbol",
          source: "commerces",
          layout: {
            visibility: "none",
            "icon-image": ["get", "icone"],
            "icon-size": ["interpolate", ["linear"], ["zoom"], 14, 0.7, 16, 0.95, 18, 1.3, 20, 1.5],
            "icon-allow-overlap": true,
            "icon-ignore-placement": true,
            "symbol-sort-key": ["get", "num"],
          },
          paint: {},
        },
        {
          id: "commerces-pastilles",
          type: "circle",
          source: "commerces",
          layout: { visibility: "none", "circle-sort-key": ["get", "num"] },
          paint: {
            "circle-color": ["get", "couleur"],
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 14, 6.5, 16, 9, 18, 12, 20, 14],
            "circle-stroke-color": "#ffffff",
            "circle-stroke-width": 1.2,
          },
        },
        {
          id: "commerces-etiquettes",
          type: "symbol",
          source: "commerces",
          minzoom: 15.5,
          layout: {
            visibility: "none",
            "text-field": ["get", "nom"],
            "text-font": ["Source Sans Pro Regular"],
            "text-size": 10.5,
            "text-variable-anchor": ["left", "right", "top", "bottom"],
            "text-radial-offset": 1.1,
            "text-justify": "auto",
            "text-max-width": 9,
            "text-allow-overlap": false,
            "symbol-sort-key": ["get", "num"],
          },
          paint: { "text-color": "#1d1d1f", "text-halo-color": "rgba(255,255,255,0.92)", "text-halo-width": 1.4 },
        },
        {
          id: "courbes",
          type: "line",
          source: "courbes",
          layout: { visibility: "none", "line-join": "round" },
          paint: {
            "line-color": "#6b4a2c",
            "line-opacity": 0.85,
            "line-width": ["case", ["get", "maitresse"], 1.7, 1],
            "line-dasharray": [3, 2],
          },
        },
        {
          id: "courbes-cotes",
          type: "symbol",
          source: "courbes",
          filter: ["get", "maitresse"],
          layout: {
            visibility: "none",
            "symbol-placement": "line",
            "symbol-spacing": 260,
            "text-field": ["get", "label"],
            "text-font": ["Source Sans Pro Regular"],
            "text-size": 11,
            "text-max-angle": 35,
            "text-keep-upright": true,
          },
          paint: { "text-color": "#6b4e32", "text-halo-color": "rgba(255,255,255,0.9)", "text-halo-width": 1.5 },
        },
        {
          id: "carroyage",
          type: "line",
          source: "carroyage",
          layout: { visibility: "none" },
          paint: { "line-color": "#3a3a3c", "line-opacity": 0.45, "line-width": ["case", ["get", "majeur"], 1, 0.5] },
        },
        { id: "perimetre", type: "line", source: "perimetre", paint: { "line-color": "#3a3a3c", "line-width": 1.5, "line-dasharray": [3, 2] } },
        // Périmètre de projet : trait épais, même rouge que la carte du diagnostic.
        // Parcelles en cours de choix (pendant la sélection seulement).
        { id: "perimetre-selection-fond", type: "fill", source: "perimetre-selection", paint: { "fill-color": "#c4322b", "fill-opacity": 0.22 } },
        { id: "perimetre-selection-ligne", type: "line", source: "perimetre-selection", paint: { "line-color": "#c4322b", "line-width": 1.5 } },
        { id: "perimetre-projet", type: "line", source: "perimetre-projet", layout: { "line-join": "round" }, paint: { "line-color": "#c4322b", "line-width": 3 } },
        // Coupe de terrain : trait A–B (posé sur le relief en 3D), points clés, curseur du profil.
        { id: "coupe-halo", type: "line", source: "coupe", filter: ["==", ["geometry-type"], "LineString"], layout: { "line-cap": "round" }, paint: { "line-color": "#ffffff", "line-width": 5, "line-opacity": 0.85 } },
        { id: "coupe-ligne", type: "line", source: "coupe", filter: ["==", ["geometry-type"], "LineString"], layout: { "line-cap": "round" }, paint: { "line-color": "#1d1d1f", "line-width": 2, "line-opacity": ["case", ["get", "apercu"], 0.5, 1] } },
        { id: "coupe-points", type: "circle", source: "coupe", filter: ["==", ["geometry-type"], "Point"], paint: { "circle-radius": ["case", ["==", ["get", "role"], "curseur"], 5, 4], "circle-color": ["case", ["==", ["get", "role"], "curseur"], "#f5b301", "#1d1d1f"], "circle-stroke-color": "#ffffff", "circle-stroke-width": 1.5 } },
        {
          id: "coupe-etiquettes",
          type: "symbol",
          source: "coupe",
          filter: ["all", ["==", ["geometry-type"], "Point"], ["has", "label"]],
          layout: { "text-field": ["get", "label"], "text-font": ["Source Sans Pro Regular"], "text-size": 11, "text-offset": [0, -1.2], "text-allow-overlap": true },
          paint: { "text-color": "#1d1d1f", "text-halo-color": "rgba(255,255,255,0.92)", "text-halo-width": 1.5 },
        },
      ],
    },
    center: [2.5, 46.6],
    zoom: 5,
    maxPitch: 75,
    attributionControl: { compact: true },
    canvasContextAttributes: { preserveDrawingBuffer: true }, // exports (mise en page)
    // Export de la vue 3D : la carte est rendue à haute résolution le temps de la capture.
    maxCanvasSize: [8192, 8192],
  });
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");
  map.addControl(new maplibregl.ScaleControl({ unit: "metric", maxWidth: 140 }), "bottom-right");
  // Arbres en volume (three.js), sous le carroyage et le périmètre.
  const coucheArbres = creerCoucheArbres3D("arbres-3d");
  const coucheCanopee3D = creerCoucheCanopee3D("canopee-3d");
  const coucheBati3D = creerCoucheBati3D("bati-lidar-3d");
  const coucheContours3D = creerCoucheContours3D("bati-contours-3d");
  const coucheMaquette = creerCoucheMaquette3D("maquette");
  const coucheCourse = creerCoucheCourseSoleil("course-3d");
  coucheCourse.setPlan(true); // l'atelier s'ouvre en 2D
  const coucheCoupe3D = creerCoucheCoupe3D("coupe-3d");
  const pret = new Promise<void>((r) =>
    map.once("load", () => {
      map.addLayer(coucheArbres, "carroyage");
      map.setLayoutProperty("arbres-3d", "visibility", "none");
      map.addLayer(coucheCanopee3D, "carroyage");
      map.setLayoutProperty("canopee-3d", "visibility", "none");
      // Avant les arbres et la canopée : semi-transparents, ils n'écrivent pas la
      // profondeur ; dessinés avant eux, les bâtiments masquaient les arbres situés devant.
      map.addLayer(coucheBati3D, "arbres-3d");
      map.setLayoutProperty("bati-lidar-3d", "visibility", "none");
      // Arêtes gris clair des extrusions (3D), dessinées juste après elles.
      map.addLayer(coucheContours3D, "arbres-3d");
      map.setLayoutProperty("bati-contours-3d", "visibility", "none");
      // Maquette du projet : opaque, avec le bâti, avant les arbres semi-transparents.
      map.addLayer(coucheMaquette, "arbres-3d");
      map.setLayoutProperty("maquette", "visibility", "none");
      map.addLayer(coucheCourse, "carroyage");
      map.setLayoutProperty("course-3d", "visibility", "none");
      map.addLayer(coucheCoupe3D, "carroyage");
      map.setLayoutProperty("coupe-3d", "visibility", "none");
      r();
    }),
  );

  // Perte du contexte WebGL (carte graphique saturée ou réinitialisée par le
  // navigateur) : MapLibre restaure sa carte, mais pas les couches three.js ;
  // on les ré-ajoute. Message tant que la carte n'est pas revenue.
  const perte = document.createElement("div");
  perte.className = "at-perte";
  perte.hidden = true;
  perte.innerHTML = `La carte graphique a interrompu l'affichage. Restauration en cours…
    <button type="button">Recharger l'atelier</button>`;
  perte.querySelector("button")!.addEventListener("click", () => location.reload());
  canvasEl.parentElement?.appendChild(perte);
  map.on("webglcontextlost", () => {
    perte.hidden = false;
  });
  map.on("webglcontextrestored", () => {
    for (const [id, c] of [["arbres-3d", coucheArbres], ["canopee-3d", coucheCanopee3D], ["bati-lidar-3d", coucheBati3D], ["maquette", coucheMaquette], ["course-3d", coucheCourse], ["coupe-3d", coucheCoupe3D]] as const) {
      if (map.getLayer(id)) map.removeLayer(id);
      const avant = (id === "bati-lidar-3d" || id === "maquette") && map.getLayer("arbres-3d") ? "arbres-3d" : map.getLayer("carroyage") ? "carroyage" : undefined;
      map.addLayer(c, avant);
    }
    majCoupe3D(true);
    appliquer("bati");
    appliquer("arbres");
    appliquer("course");
    perte.hidden = true;
    map.triggerRepaint();
  });

  // --- Application de l'état aux couches ---------------------------------------
  const PROP: Record<string, string> = { hillshade: "hillshade-exaggeration", raster: "raster-opacity", fill: "fill-opacity", circle: "circle-opacity", line: "line-opacity", "fill-extrusion": "fill-extrusion-opacity" };
  function couchesMap(id: string): string[] {
    if (id === "fond") return [];
    if (id === "cadastre") return ["cadastre-aplat", "cadastre", "cadastre-numeros"];
    if (id === "bati") return ["bati-2d", "bati-cadastre", "bati-3d", "bati-contours-3d", "bati-lidar-3d"];
    if (id === "arbres") return ["arbres", "arbres-3d", "canopee-3d"];
    if (id === "repere") return [];
    if (id === "course") return ["course-3d"];
    if (id === "courbes") return ["courbes", "courbes-cotes"];
    if (id === "isochrones") return ["isochrones", "isochrones-ligne", "isochrones-cotes"];
    if (id === "equipements") return ["equipements"];
    if (id === "tc") return ["tc-lignes", "tc-refs", "tc-arrets", "tc-noms"];
    if (id === "commerces") return ["commerces-icones", "commerces-pastilles", "commerces-etiquettes"];
    if (id === "lineaire") return ["lineaire-actif", "lineaire-vacant"];
    if (id === "patrimoine-mh") return ["patrimoine-abords", "patrimoine-mh", "patrimoine-noms"];
    if (id === "patrimoine-sites") return ["patrimoine-sites", "patrimoine-sites-ligne"];
    if (id === "patrimoine-spr") return ["patrimoine-spr", "patrimoine-spr-ligne"];
    if (id === "ensoleillement") return ["ensoleillement"];
    return [id];
  }
  function appliquer(id: string): void {
    const e = etat.get(id)!;
    if (id === "fond") {
      map.setLayoutProperty("fond-plan", "visibility", e.actif && fond === "plan" ? "visible" : "none");
      map.setLayoutProperty("fond-photo", "visibility", e.actif && (fond === "photo" || (fond === "compose" && photoDessous)) ? "visible" : "none");
      map.setPaintProperty("fond-plan", "raster-opacity", e.opacite);
      // Photo sous le fond composé : photo pleine, la réglette règle le Plan IGN posé dessus.
      map.setPaintProperty("fond-photo", "raster-opacity", fond === "compose" && photoDessous ? photo.opacite : e.opacite);
      // Effet sobre sur mesure : désaturation (noir et blanc à 0 %) et éclaircissement.
      map.setPaintProperty("fond-photo", "raster-saturation", photo.couleurs - 1);
      map.setPaintProperty("fond-photo", "raster-brightness-min", photo.eclaircir * 0.85);
      const photoVisible = fond === "photo" || (fond === "compose" && photoDessous);
      root.querySelector<HTMLElement>(".at-photo-reglages")!.hidden = !photoVisible;
      // En mode « Photo », la réglette principale règle déjà l'opacité.
      root.querySelector<HTMLElement>("[data-ligne-photo-opacite]")!.hidden = fond === "photo";
      root.querySelector<HTMLElement>(".at-themes-ign")!.hidden = fond !== "compose";
      if (fond === "compose" && !couchesIgn) void chargerFondIgn();
      for (const c of couchesIgn ?? []) {
        if (!map.getLayer(c.layer.id)) continue;
        const theme = themesIgn.get(c.theme) && !(photoDessous && c.theme === "fond");
        map.setLayoutProperty(c.layer.id, "visibility", e.actif && fond === "compose" && theme ? "visible" : "none");
        // Les noms ont leur propre opacité, indépendante de la réglette du fond.
        for (const prop of OPACITE[c.layer.type] ?? []) map.setPaintProperty(c.layer.id, prop, c.theme === "noms" ? photo.noms : e.opacite);
      }
    }
    for (const lid of couchesMap(id)) {
      const layer = map.getLayer(lid);
      if (!layer) continue;
      let visible = e.actif;
      if (lid === "bati-2d") visible = e.actif && !mode3d;
      if (lid === "commerces-icones") visible = e.actif && etiquettesCommerces !== "numeros";
      if (lid === "commerces-pastilles") visible = e.actif && etiquettesCommerces === "numeros";
      if (lid === "commerces-etiquettes") visible = e.actif && etiquettesCommerces !== "aucune";
      if (lid === "bati-cadastre") visible = e.actif && !mode3d && empriseBati === "cadastre";
      if (lid === "bati-3d") visible = e.actif && mode3d && batiRendu === "extrude";
      if (lid === "bati-contours-3d") visible = e.actif && mode3d && batiRendu === "extrude";
      if (lid === "bati-lidar-3d") visible = e.actif && mode3d && batiRendu !== "extrude";
      // Arbres en volume dans les deux vues (vus en plan en 2D), ou en points.
      if (lid === "arbres") visible = e.actif && rendu === "point";
      if (lid === "arbres-3d") visible = e.actif && rendu === "volume";
      if (lid === "canopee-3d") visible = e.actif && rendu === "canopee";
      if (lid === "cadastre-numeros") visible = e.actif && numerosCadastre;
      if (lid === "cadastre-aplat") visible = e.actif && aplatParcelles;
      map.setLayoutProperty(lid, "visibility", visible ? "visible" : "none");
      const prop = PROP[layer.type];
      // Isochrones : la réglette règle le remplissage ; les contours restent nets.
      // Patrimoine : aplats légers pour les sites et SPR, contours et noms toujours nets.
      const aplatLeger = lid === "patrimoine-sites" || lid === "patrimoine-spr";
      const net = lid === "isochrones-ligne" || lid === "patrimoine-abords" || lid.endsWith("-ligne") || lid === "patrimoine-noms";
      if (prop && !net) map.setPaintProperty(lid, prop, aplatLeger ? e.opacite * 0.3 : lid === "cadastre-aplat" ? e.opacite * 0.7 : e.opacite);
      if (lid === "arbres-3d") coucheArbres.setOpacite(e.opacite);
      if (lid === "canopee-3d") coucheCanopee3D.setOpacite(e.opacite);
      if (lid === "bati-lidar-3d") coucheBati3D.setOpacite(e.opacite);
      if (lid === "bati-contours-3d") coucheContours3D.setOpacite(e.opacite);
      if (lid === "maquette") {
        coucheMaquette.setOpacite(e.opacite);
        // Maquette affichée ou masquée : le bâti existant dessous revient ou disparaît.
        if (e.actif !== maquetteVisible) {
          maquetteVisible = e.actif;
          if (maquette) publierBati();
        }
      }
      if (lid === "course-3d") coucheCourse.setOpacite(e.opacite);
      if (lid === "arbres") map.setPaintProperty(lid, "circle-stroke-opacity", e.opacite);
      if (lid === "courbes-cotes") map.setPaintProperty(lid, "text-opacity", e.opacite);
      if (lid === "equipements") map.setPaintProperty(lid, "circle-stroke-opacity", e.opacite);
      if (lid === "tc-arrets") map.setPaintProperty(lid, "circle-stroke-opacity", e.opacite);
      if (lid === "tc-refs" || lid === "tc-noms") map.setPaintProperty(lid, "text-opacity", e.opacite);
      if (lid === "commerces-icones") map.setPaintProperty(lid, "icon-opacity", e.opacite);
      if (lid === "commerces-etiquettes") map.setPaintProperty(lid, "text-opacity", e.opacite);
      if (lid === "commerces-pastilles") {
        map.setPaintProperty(lid, "circle-opacity", e.opacite);
        map.setPaintProperty(lid, "circle-stroke-opacity", e.opacite);
      }
      if (lid === "cadastre-numeros") map.setPaintProperty(lid, "text-opacity", e.opacite);
    }
    if (id === "bati" && e.actif && mode3d && batiRendu !== "extrude") void chargerBatiLidar();
    if (id === "relief") {
      texteRelief = "";
      majTerrain();
    }
    if (id === "courbes" && e.actif) void dessinerCourbes();
    if (id === "isochrones" && e.actif) void dessinerIsochrones();
    if (id === "equipements" && e.actif) void dessinerEquipements();
    if (id === "tc" && e.actif) void dessinerTransports();
    if (id === "commerces" && e.actif) void dessinerCommerces();
    if (id === "lineaire" && e.actif) void dessinerLineaire();
    if (id === "lst" && e.actif) void chargerLst();
    if (id === "esquisse") placerCoucheEsquisse();
    if (id.startsWith("patrimoine-") && e.actif) void dessinerPatrimoine();
    if (id === "repere" && marker) {
      const el = marker.getElement();
      el.style.display = e.actif ? "" : "none";
      el.style.opacity = String(e.opacite);
    }
    if (id === "carroyage" && e.actif) dessinerCarroyage();
    if (id === "ombres" || id === "arbres") {
      const o = etat.get("ombres")!;
      if (map.getLayer("ombres-arbres")) {
        map.setLayoutProperty("ombres-arbres", "visibility", o.actif && etat.get("arbres")!.actif ? "visible" : "none");
        map.setPaintProperty("ombres-arbres", "fill-opacity", o.opacite * 0.8);
      }
    }
    if (id === "ombres" && !e.actif) eclairer(null);
    if (id === "ombres" || id === "course") {
      // Le panneau date / heure sert aux ombres et à la course du soleil.
      soleilPanel.hidden = !panneauSoleilUtile();
      if (e.actif) demanderOmbres();
    }
    if (id === "ensoleillement") {
      soleilPanel.hidden = !panneauSoleilUtile();
      if (e.actif) void chargerCouche("bati").then(demanderCumul);
      if (e.actif && site) preparerRelief(site);
    }
    if (id === "ombre-relief") {
      soleilPanel.hidden = !panneauSoleilUtile();
      if (e.actif && site) preparerRelief(site);
      majOmbreRelief();
    }
  }
  function panneauSoleilUtile(): boolean {
    return ["ombres", "course", "ensoleillement", "ombre-relief"].some((c) => etat.get(c)!.actif);
  }
  function compter(): void {
    const n = [...etat.values()].filter((e) => e.actif).length;
    q<HTMLElement>(".at-compte").textContent = `${n} active${n > 1 ? "s" : ""}`;
    // Par thème : couches actives, utile quand le thème est replié.
    for (const f of FAMILLES) {
      const cs = COUCHES.filter((c) => c.famille === f);
      const a = cs.filter((c) => etat.get(c.id)!.actif).length;
      const el = root.querySelector<HTMLElement>(`[data-famille="${f}"] .at-famille-n`);
      if (el) el.textContent = a ? `${a}/${cs.length}` : "";
    }
  }
  // Thèmes repliables ; l'état est retenu dans ce navigateur.
  root.querySelectorAll<HTMLButtonElement>(".at-famille-btn").forEach((b) =>
    b.addEventListener("click", () => {
      const sec = b.closest<HTMLElement>(".at-famille")!;
      const f = sec.dataset.famille!;
      const replie = !sec.classList.contains("repliee");
      sec.classList.toggle("repliee", replie);
      b.setAttribute("aria-expanded", String(!replie));
      if (replie) famillesRepliees.add(f);
      else famillesRepliees.delete(f);
      try {
        localStorage.setItem(CLE_REPLIEES, JSON.stringify([...famillesRepliees]));
      } catch {
        /* stockage indisponible : l'état vaut pour la session */
      }
    }),
  );

  // --- Coloration du bâti ----------------------------------------------------------
  function couleurBati(): maplibregl.DataDrivenPropertyValueSpecification<string> {
    if (coloration === "neutre") return NEUTRE;
    if (coloration === "usage") {
      return ["match", ["get", "usage"], ...USAGES.flatMap((u) => [u.valeur, u.color]), USAGE_AUTRE] as unknown as maplibregl.ExpressionSpecification;
    }
    return [
      "case",
      ["!", ["get", "connue"]],
      INCONNU,
      ["step", ["get", "h"], HAUTEURS[0].color, ...HAUTEURS.slice(0, -1).flatMap((c, i) => [c.max, HAUTEURS[i + 1].color])],
    ] as maplibregl.ExpressionSpecification;
  }
  /** Couleur de chaque bâtiment, mêmes règles que couleurBati(), pour les volumes LiDAR. */
  function couleursBatiLidar(data: BuildingsResult): number[] {
    const hex = (c: string) => parseInt(c.slice(1), 16);
    return data.buildings.map((b) => {
      if (coloration === "neutre") return hex(NEUTRE);
      if (coloration === "usage") return hex(USAGES.find((u) => u.valeur === (b.info?.usage ?? ""))?.color ?? USAGE_AUTRE);
      if (b.heightM === null) return hex(INCONNU);
      return hex((HAUTEURS.find((h) => b.heightM! < h.max) ?? HAUTEURS[HAUTEURS.length - 1]).color);
    });
  }

  // --- Bâti en volumes mesurés (LiDAR HD) --------------------------------------------
  let batiLidarPour: BuildingsResult | null = null;
  let dernierBilanBati: { bilan: BilanBati3D; couverture: number } | null = null;
  function afficherBilanBati(): void {
    if (!dernierBilanBati || batiRendu === "extrude") return;
    const { bilan, couverture } = dernierBilanBati;
    const fr = (v: number) => v.toLocaleString("fr-FR", { maximumFractionDigits: 1 });
    texteBatiLidar(
      bilan.mesures === 0
        ? "LiDAR HD pas encore publié ici : volumes extrudés à la hauteur BD TOPO, toit plat."
        : (batiRendu === "plans"
            ? `Toits reconstruits en ${bilan.pans ?? 0} pans plans à partir du LiDAR HD (maille de ${fr(bilan.pixelM)} m) pour ${bilan.mesures} bâtiments sur ${bilan.batiments}`
            : `Volumes mesurés par le LiDAR HD (maille de ${fr(bilan.pixelM)} m) pour ${bilan.mesures} bâtiments sur ${bilan.batiments}`) +
            (bilan.mesures < bilan.batiments ? " ; les autres, peu couverts, extrudés à leur hauteur BD TOPO (toit plat)." : ".") +
            " Houppiers (CoSIA) et pixels au-dessus du faîtage BD TOPO écartés." +
            (couverture < 1 ? ` ${Math.round((1 - couverture) * 100)} % des tuiles LiDAR refusées par l'IGN : réactiver le bâti pour compléter.` : ""),
    );
  }
  function texteBatiLidar(t: string): void {
    const p = q<HTMLElement>("[data-bati-lidar]");
    p.hidden = !t;
    p.textContent = t;
  }
  async function chargerBatiLidar(): Promise<void> {
    if (!site || !dernierBatiData || batiLidarPour === dernierBatiData) return;
    const ctx = site, data = dernierBatiData;
    batiLidarPour = data;
    texteBatiLidar("Lecture du LiDAR HD pour les volumes…");
    coucheBati3D.setMode(batiRendu === "plans" ? "plans" : "brut");
    try {
      const g = await grilleSursol(ctx.lat, ctx.lon, ctx.radiusM ?? 150, (f, t) => texteBatiLidar(`Lecture du LiDAR HD pour les volumes : ${f} / ${t} tuiles…`));
      if (site !== ctx || dernierBatiData !== data) return;
      const couleurs = couleursBatiLidar(data);
      const bilan = coucheBati3D.setBati(
        g,
        data.buildings.map((b, k) => ({ ring: b.polygon.map((p) => [p.lon, p.lat] as [number, number]), hRepli: b.heightM ?? DEFAULT_HEIGHT_M, faitage: b.info?.faitageM, couleur: couleurs[k] })),
        ctx.lat,
        ctx.lon,
      );
      dernierBilanBati = { bilan, couverture: g.couverture };
      afficherBilanBati();
    } catch {
      if (dernierBatiData !== data) return;
      batiLidarPour = null;
      texteBatiLidar("LiDAR HD indisponible (service de l'IGN muet ou pas encore publié ici) : volumes extrudés BD TOPO.");
      batiRendu = "extrude";
      root.querySelectorAll("[data-bati-rendu]").forEach((x) => x.setAttribute("aria-pressed", String(x.getAttribute("data-bati-rendu") === batiRendu)));
      appliquer("bati");
    }
  }
  /** Emprises du cadastre : elles remplacent celles de la BD TOPO dès le zoom 17 (où le cadastre a ses bâtiments). */
  function appliquerEmpriseBati(): void {
    map.setLayerZoomRange("bati-2d", 0, empriseBati === "cadastre" ? 17 : 24);
    appliquer("bati");
  }
  root.querySelectorAll<HTMLButtonElement>("[data-emprise-bati]").forEach((b) =>
    b.addEventListener("click", async () => {
      empriseBati = b.dataset.empriseBati as typeof empriseBati;
      root.querySelectorAll("[data-emprise-bati]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      try {
        localStorage.setItem("atelier:emprise-bati", empriseBati);
      } catch {
        /* rien */
      }
      await pret;
      appliquerEmpriseBati();
    }),
  );
  void pret.then(() => empriseBati === "cadastre" && appliquerEmpriseBati());
  root.querySelectorAll<HTMLButtonElement>("[data-bati-rendu]").forEach((b) =>
    b.addEventListener("click", async () => {
      batiRendu = b.dataset.batiRendu as typeof batiRendu;
      root.querySelectorAll("[data-bati-rendu]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      try {
        localStorage.setItem("atelier:bati-rendu", batiRendu);
      } catch {
        /* rien */
      }
      await pret;
      if (batiRendu === "extrude") texteBatiLidar("");
      else {
        const b = coucheBati3D.setMode(batiRendu === "plans" ? "plans" : "brut");
        if (dernierBilanBati) {
          dernierBilanBati.bilan = b;
          afficherBilanBati();
        }
        if (!mode3d) texteBatiLidar("Volumes mesurés visibles en vue 3D.");
      }
      appliquer("bati");
    }),
  );

  function legendeBati(): string {
    const pastille = (color: string, label: string) => `<span><i style="background:${color}"></i>${esc(label)}</span>`;
    if (coloration === "neutre") return "";
    if (coloration === "usage") return USAGES.map((u) => pastille(u.color, u.valeur)).join("") + pastille(USAGE_AUTRE, "Annexe, autre ou inconnu");
    return HAUTEURS.map((h) => pastille(h.color, `${h.label} m`)).join("") + pastille(INCONNU, `inconnue (${DEFAULT_HEIGHT_M} m supposés)`);
  }
  function appliquerColoration(): void {
    if (etat.get("ombres")!.actif && dernierSoleil) eclairer(dernierSoleil);
    map.setPaintProperty("bati-2d", "fill-color", couleurBati());
    map.setPaintProperty("bati-3d", "fill-extrusion-color", couleurBati());
    if (dernierBatiData) coucheBati3D.setCouleurs(couleursBatiLidar(dernierBatiData));
    q<HTMLElement>("[data-legende-bati]").innerHTML = legendeBati();
    root.querySelectorAll<HTMLButtonElement>("[data-cosia]").forEach((b) =>
    b.addEventListener("click", async () => {
      millesime = b.dataset.cosia as MillesimeCosia;
      root.querySelectorAll("[data-cosia]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      await pret;
      (map.getSource("cosia") as maplibregl.RasterTileSource).setTiles([tuilesCosia(millesime)]);
    }),
  );
  root.querySelectorAll<HTMLButtonElement>("[data-arbres-src]").forEach((b) =>
    b.addEventListener("click", async () => {
      sourceArbres = b.dataset.arbresSrc as typeof sourceArbres;
      root.querySelectorAll("[data-arbres-src]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      await pret;
      charge.delete("arbres");
      if (etat.get("arbres")!.actif) void chargerCouche("arbres");
    }),
  );
  root.querySelectorAll<HTMLButtonElement>("[data-rendu]").forEach((b) =>
    b.addEventListener("click", async () => {
      rendu = b.dataset.rendu as typeof rendu;
      root.querySelectorAll("[data-rendu]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      await pret;
      appliquer("arbres");
      if (rendu === "canopee") void chargerCanopee3D();
    }),
  );
  root.querySelectorAll<HTMLButtonElement>("[data-pas]").forEach((b) =>
    b.addEventListener("click", async () => {
      pas = Number(b.dataset.pas) as typeof pas;
      root.querySelectorAll("[data-pas]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      await pret;
      dessinerCarroyage();
    }),
  );
  root.querySelectorAll<HTMLButtonElement>("[data-colo]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.colo === coloration)));
  }

  // --- Interactions du panneau ---------------------------------------------------
  root.querySelectorAll<HTMLElement>(".at-couche").forEach((el) => {
    const id = el.dataset.couche!;
    const e = etat.get(id)!;
    const sw = el.querySelector<HTMLInputElement>(".switch")!;
    const range = el.querySelector<HTMLInputElement>(':scope > .at-reglages > .at-opacite input[type="range"]')!;
    const out = el.querySelector(":scope > .at-reglages > .at-opacite output")!;
    sw.addEventListener("change", async () => {
      e.actif = sw.checked;
      el.classList.toggle("on", e.actif);
      compter();
      await pret;
      appliquer(id);
      if (e.actif) void chargerCouche(id);
    });
    range.addEventListener("input", async () => {
      e.opacite = Number(range.value) / 100;
      out.textContent = `${range.value} %`;
      await pret;
      appliquer(id);
    });
  });
  // --- Fond composé (Plan IGN vectoriel par thèmes) -------------------------------------
  async function chargerFondIgn(): Promise<void> {
    try {
      const { source, couches } = await chargerStylePlanIgn();
      await pret;
      if (!map.getSource("plan_ign")) map.addSource("plan_ign", source as maplibregl.SourceSpecification);
      // Sous l'ombrage du relief et toutes nos couches, au-dessus des fonds raster ;
      // sauf les noms, toujours lisibles : au-dessus du bâti et des couches
      // thématiques, juste sous la coupe et le repère du site.
      for (const c of couches)
        if (!map.getLayer(c.layer.id)) map.addLayer(c.layer as unknown as maplibregl.LayerSpecification, c.theme === "noms" ? "coupe-halo" : "relief");
      couchesIgn = couches;
      appliquer("fond");
    } catch {
      etatCouche("fond", "Plan IGN vectoriel indisponible pour le moment.");
    }
  }
  // Mode de fusion des ombrages LiDAR : « produit » (voile multiplicatif) ou normal.
  root.querySelectorAll<HTMLButtonElement>("[data-produit]").forEach((b) =>
    b.addEventListener("click", async () => {
      const c = COUCHES.find((x) => x.id === b.dataset.produit)!;
      root.querySelectorAll(`[data-produit="${c.id}"]`).forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      await pret;
      (map.getSource(c.id) as maplibregl.RasterTileSource).setTiles([b.dataset.fusion === "produit" ? enProduit(c.tuiles!) : c.tuiles!]);
    }),
  );
  root.querySelectorAll<HTMLInputElement>("[data-photo]").forEach((r) =>
    r.addEventListener("input", async () => {
      photo[r.dataset.photo as keyof typeof photo] = Number(r.value) / 100;
      r.parentElement!.querySelector("output")!.textContent = `${r.value} %`;
      await pret;
      appliquer("fond");
    }),
  );
  root.querySelector<HTMLInputElement>("[data-photo-dessous]")!.addEventListener("change", async (ev) => {
    photoDessous = (ev.target as HTMLInputElement).checked;
    // Le thème « Fond » (aplat opaque) masquerait la photo : décoché avec elle.
    const fondCb = root.querySelector<HTMLInputElement>('[data-theme-ign="fond"]')!;
    fondCb.disabled = photoDessous;
    await pret;
    appliquer("fond");
  });
  root.querySelectorAll<HTMLInputElement>("[data-theme-ign]").forEach((cb) =>
    cb.addEventListener("change", async () => {
      themesIgn.set(cb.dataset.themeIgn as ThemeIgn, cb.checked);
      await pret;
      appliquer("fond");
    }),
  );
  root.querySelectorAll<HTMLButtonElement>("[data-parcelles]").forEach((b) =>
    b.addEventListener("click", async () => {
      aplatParcelles = b.dataset.parcelles === "aplat";
      root.querySelectorAll("[data-parcelles]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      await pret;
      appliquer("cadastre");
    }),
  );
  root.querySelectorAll<HTMLButtonElement>("[data-numeros]").forEach((b) =>
    b.addEventListener("click", async () => {
      numerosCadastre = b.dataset.numeros === "oui";
      root.querySelectorAll("[data-numeros]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      await pret;
      appliquer("cadastre");
    }),
  );
  root.querySelectorAll<HTMLButtonElement>("[data-fond]").forEach((b) =>
    b.addEventListener("click", async () => {
      fond = b.dataset.fond as Fond;
      root.querySelectorAll("[data-fond]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      await pret;
      appliquer("fond");
      majRideau();
    }),
  );

  // --- Photos aériennes anciennes et rideau de comparaison ---------------------
  const selMillesime = q<HTMLSelectElement>("[data-millesime]");
  const selRideau = q<HTMLSelectElement>("[data-rideau]");
  const noteMillesime = q<HTMLElement>("[data-millesime-note]");
  const rideau = creerRideau(map);
  /** Teste la couverture de toutes les périodes anciennes au site (une tuile chacune, 3 à la fois). */
  async function sonderMillesimes(ctx: SiteContext): Promise<void> {
    const ici = () => !!site && site.lat === ctx.lat && site.lon === ctx.lon;
    couvertures.clear();
    for (const m of MILLESIMES) if (m.id !== "actuelle") couvertures.set(m.id, { couverture: "test", tms: m.tms });
    majOptionsMillesimes();
    const file = MILLESIMES.filter((m) => m.id !== "actuelle");
    let i = 0;
    await Promise.all(
      Array.from({ length: 3 }, async () => {
        while (i < file.length) {
          const m = file[i++];
          const r = await sonderMillesime(m, ctx.lat, ctx.lon);
          if (!ici()) return;
          couvertures.set(m.id, r);
          majOptionsMillesimes();
        }
      }),
    );
    // Le millésime affiché ou comparé a pu changer de jeu de tuiles : on le recharge.
    if (ici()) {
      if (millesimePhoto !== "actuelle") afficherMillesime();
      majRideau();
    }
  }
  const libelleCouverture = (id: string) => {
    const c = couvertures.get(id)?.couverture;
    return c === "non" ? " — non couvert ici" : c === "test" ? " — vérification…" : c === "inconnue" ? " — non vérifié" : "";
  };
  function majOptionsMillesimes(): void {
    for (const sel of [selMillesime, selRideau])
      for (const o of Array.from(sel.options)) {
        if (!o.value || o.value === "actuelle") continue;
        o.textContent = periodePhoto(o.value).titre + libelleCouverture(o.value);
        o.disabled = couvertures.get(o.value)?.couverture === "non";
      }
    majNoteMillesime();
  }
  function majNoteMillesime(): void {
    const id = comparerAvec || (millesimePhoto !== "actuelle" ? millesimePhoto : "");
    const non = MILLESIMES.filter((m) => couvertures.get(m.id)?.couverture === "non").map((m) => m.titre);
    const textes: string[] = [];
    if (id) {
      const m = periodePhoto(id);
      const c = couvertures.get(id)?.couverture;
      textes.push(
        `${m.titre} : orthophotographie IGN${m.id < "2000" ? " (BD ORTHO® Historique)" : ""}${m.gris ? ", noir et blanc" : ""} ; date exacte de prise de vue selon le secteur, dans la période.` +
          (c === "inconnue" ? " Couverture au site non vérifiée (service injoignable)." : ""),
      );
    }
    if (non.length) textes.push(`Non couvert ici : ${non.join(", ")} (périodes encore en cours de constitution à l'IGN).`);
    noteMillesime.textContent = textes.join(" ");
    noteMillesime.hidden = !textes.length;
  }
  /** Remplace la source de la photo (le zoom maximal change selon la période). */
  function afficherMillesime(): void {
    const m = periodePhoto(millesimePhoto);
    const tms = couvertures.get(m.id)?.tms ?? m.tms;
    const avant = map.getStyle().layers.map((l) => l.id);
    const suivante = avant[avant.indexOf("fond-photo") + 1];
    map.removeLayer("fond-photo");
    map.removeSource("photo");
    map.addSource("photo", { type: "raster", tiles: [tuilesMillesime(m, tms)], tileSize: 256, maxzoom: m.zoomMax, attribution: "© IGN" });
    map.addLayer({ id: "fond-photo", type: "raster", source: "photo", layout: { visibility: "none" }, paint: { "raster-opacity": 0.7 } }, suivante);
    appliquer("fond");
    majNoteMillesime();
    majRideau();
  }
  /** Source de la photo affichée, pour la légende et les exports. */
  const sourcePhoto = () => {
    const m = periodePhoto(millesimePhoto);
    return m.id === "actuelle" ? "IGN BD ORTHO®" : `IGN ${m.id < "2000" ? "BD ORTHO® Historique" : "orthophotographies"} ${m.titre}`;
  };
  /** Libellé du côté droit du rideau : ce que montre la carte principale. */
  const libelleDroite = () =>
    fond === "photo" || (fond === "compose" && photoDessous) ? `Photo ${periodePhoto(millesimePhoto).titre.toLowerCase()}` : "Carte actuelle";
  function majRideau(): void {
    if (!comparerAvec) {
      if (rideau.ouvert()) rideau.fermer();
      return;
    }
    const m = periodePhoto(comparerAvec);
    const c = couvertures.get(m.id);
    if (c?.couverture === "non") return;
    rideau.ouvrir(tuilesMillesime(m, c?.tms ?? m.tms), m.zoomMax, m.titre, libelleDroite(), !!m.gris);
  }
  selMillesime.addEventListener("change", async () => {
    millesimePhoto = selMillesime.value;
    await pret;
    // Choisir une période ancienne montre la photo : fond « Photo » si le fond n'en montre pas.
    if (millesimePhoto !== "actuelle" && !(fond === "photo" || (fond === "compose" && photoDessous))) {
      fond = "photo";
      root.querySelectorAll("[data-fond]").forEach((x) => x.setAttribute("aria-pressed", String((x as HTMLElement).dataset.fond === "photo")));
    }
    afficherMillesime();
  });
  selRideau.addEventListener("change", async () => {
    comparerAvec = selRideau.value;
    await pret;
    majRideau();
    majNoteMillesime();
  });
  root.querySelectorAll<HTMLButtonElement>("[data-colo]").forEach((b) =>
    b.addEventListener("click", async () => {
      coloration = b.dataset.colo as Coloration;
      await pret;
      appliquerColoration();
    }),
  );
  root.querySelectorAll<HTMLButtonElement>(".at-mode button").forEach((b) =>
    b.addEventListener("click", () => {
      mode3d = b.dataset.mode === "3d";
      coucheCourse.setPlan(!mode3d);
      // Focale en 3D seulement : le plan 2D garde la perspective par défaut.
      focaleEl.hidden = !mode3d;
      map.setVerticalFieldOfView(mode3d ? champVertical(focale) : FOV_DEFAUT);
      root.querySelectorAll(".at-mode button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      map.easeTo({ pitch: mode3d ? 55 : 0, bearing: mode3d ? -20 : 0, duration: 600 });
      appliquer("bati");
      appliquer("arbres");
      appliquer("esquisse");
      majTerrain();
      majCoupe3D(true);
    }),
  );

  // --- Focale de la vue 3D -----------------------------------------------------------
  // MapLibre garde l'échelle au centre de la vue : changer la focale rapproche ou
  // éloigne la caméra (effet « travelling compensé ») ; courte focale = profondeur accentuée.
  const FOV_DEFAUT = map.getVerticalFieldOfView();
  let focale: number = FOCALE_DEFAUT;
  const focaleEl = q<HTMLElement>(".at-focale");
  const focaleRange = q<HTMLInputElement>(".at-focale-reglette");
  const focaleBtn = q<HTMLButtonElement>(".at-focale-btn");
  function setFocale(f: number): void {
    const i = FOCALES.reduce((m, v, k) => (Math.abs(v - f) < Math.abs(FOCALES[m] - f) ? k : m), 0);
    focale = FOCALES[i];
    focaleRange.value = String(i);
    focaleBtn.querySelector("span")!.textContent = `${focale} mm`;
    if (mode3d) map.setVerticalFieldOfView(champVertical(focale));
  }
  focaleRange.addEventListener("input", () => setFocale(FOCALES[Number(focaleRange.value)]));
  // Réglette repliée dans le bouton : elle se déplie à côté de 2D / 3D au clic.
  focaleBtn.addEventListener("click", () => {
    const ouvrir = focaleRange.hidden;
    focaleRange.hidden = !ouvrir;
    focaleBtn.setAttribute("aria-expanded", String(ouvrir));
  });

  // --- Vues enregistrées ---------------------------------------------------------------
  // L'état est lu sur les commandes du panneau et rejoué en les actionnant : une vue
  // passe par les mêmes chemins qu'un clic, sans logique en double.
  const GROUPES = ["fond", "colo", "exag", "courbes", "alt", "arbres-src", "pas", "cosia", "rendu", "numeros", "parcelles", "mode"] as const;
  const vuesEl = q<HTMLElement>(".at-vues");
  const listeVues = q<HTMLElement>(".at-vues-liste");
  const formVue = q<HTMLFormElement>(".at-vues-form");
  const nomVue = formVue.querySelector("input")!;
  const menuVues = q<HTMLElement>(".at-vues-menu");
  const menuVue = q<HTMLElement>(".at-vue-menu");
  const msgVues = q<HTMLElement>(".at-vues-msg");
  const fichierVues = q<HTMLInputElement>(".at-vues-fichier");
  const idsCouches = COUCHES.map((c) => c.id);
  let vues: Vue[] = lireVues() ?? vuesDeDepart(idsCouches);
  let vueActive: number | null = null;
  let vueMenu = -1; // vue dont le menu est ouvert
  let renommage: number | null = null; // null : nouvelle vue

  function capturerVue(nom: string): Vue {
    const reglages: Record<string, string> = {};
    for (const g of GROUPES) {
      const b = root.querySelector<HTMLElement>(`[data-${g}][aria-pressed="true"]`);
      if (b) reglages[g] = b.getAttribute(`data-${g}`)!;
    }
    root.querySelectorAll<HTMLElement>('[data-produit][aria-pressed="true"]').forEach((b) => (reglages[`produit:${b.dataset.produit}`] = b.dataset.fusion!));
    reglages.envergure = q<HTMLInputElement>("[data-envergure]").value;
    const coches: Record<string, boolean> = { "photo-dessous": q<HTMLInputElement>("[data-photo-dessous]").checked };
    root.querySelectorAll<HTMLInputElement>("[data-theme-ign]").forEach((cb) => (coches[`theme-ign:${cb.dataset.themeIgn}`] = cb.checked));
    return {
      nom,
      couches: Object.fromEntries([...etat].map(([id, e]) => [id, [e.actif, Math.round(e.opacite * 100) / 100]])),
      reglages,
      coches,
      photo: { ...photo },
      camera: mode3d ? { pitch: Math.round(map.getPitch()), bearing: Math.round(map.getBearing()), focale } : undefined,
    };
  }
  const actionner = (el: HTMLInputElement, type: "change" | "input") => el.dispatchEvent(new Event(type, { bubbles: true }));
  function appliquerVue(v: Vue): void {
    for (const [g, val] of Object.entries(v.reglages ?? {})) {
      if (g === "mode") continue;
      if (g === "envergure") {
        const r = q<HTMLInputElement>("[data-envergure]");
        if (r.value !== val) {
          r.value = val;
          actionner(r, "input");
        }
        continue;
      }
      const sel = g.startsWith("produit:") ? `[data-produit="${g.slice(8)}"][data-fusion="${val}"]` : `[data-${g}="${val}"]`;
      const b = root.querySelector<HTMLButtonElement>(sel);
      if (b && b.getAttribute("aria-pressed") !== "true") b.click();
    }
    const coches = v.coches ?? {};
    const dessous = q<HTMLInputElement>("[data-photo-dessous]");
    if ("photo-dessous" in coches && dessous.checked !== coches["photo-dessous"]) {
      dessous.checked = coches["photo-dessous"];
      actionner(dessous, "change");
    }
    root.querySelectorAll<HTMLInputElement>("[data-theme-ign]").forEach((cb) => {
      const val = coches[`theme-ign:${cb.dataset.themeIgn}`];
      if (val !== undefined && cb.checked !== val) {
        cb.checked = val;
        actionner(cb, "change");
      }
    });
    root.querySelectorAll<HTMLInputElement>("[data-photo]").forEach((r) => {
      const val = v.photo?.[r.dataset.photo!];
      if (typeof val === "number" && Number(r.value) !== Math.round(val * 100)) {
        r.value = String(Math.round(val * 100));
        actionner(r, "input");
      }
    });
    for (const [id, [actif, opacite]] of Object.entries(v.couches)) {
      const el = root.querySelector<HTMLElement>(`.at-couche[data-couche="${id}"]`);
      if (!el) continue;
      const sw = el.querySelector<HTMLInputElement>(".switch")!;
      const range = el.querySelector<HTMLInputElement>(':scope > .at-reglages > .at-opacite input[type="range"]')!;
      if (opacite >= 0 && Number(range.value) !== Math.round(opacite * 100)) {
        range.value = String(Math.round(opacite * 100));
        actionner(range, "input");
      }
      if (sw.checked !== actif) {
        sw.checked = actif;
        actionner(sw, "change");
      }
    }
    const mode = v.reglages?.mode;
    const bMode = mode ? root.querySelector<HTMLButtonElement>(`.at-mode [data-mode="${mode}"]`) : null;
    if (bMode && bMode.getAttribute("aria-pressed") !== "true") bMode.click();
    if (v.camera && mode3d) {
      setFocale(v.camera.focale);
      map.easeTo({ pitch: v.camera.pitch, bearing: v.camera.bearing, duration: 700 });
    }
  }
  function dessinerVues(): void {
    listeVues.innerHTML = vues.length
      ? vues
          .map(
            (v, i) => `<span class="at-vue">
              <button type="button" class="at-vue-btn" data-vue-i="${i}" aria-pressed="${i === vueActive}">${esc(v.nom)}${v.camera ? '<span class="at-vue-3d">3D</span>' : ""}</button>
              <button type="button" class="at-vue-plus" data-vue-menu="${i}" aria-label="Actions sur la vue ${esc(v.nom)}" aria-haspopup="menu">⋯</button>
            </span>`,
          )
          .join("")
      : '<p class="at-note">Aucune vue : réglez les couches, puis « Enregistrer ».</p>';
    // Thème replié : la vue active reste lisible dans l'en-tête.
    q<HTMLElement>(".at-vues-active").textContent = vueActive !== null && vues[vueActive] ? ` · ${vues[vueActive].nom}` : "";
  }
  q<HTMLButtonElement>(".at-vues-titre").addEventListener("click", (ev) => {
    const replie = !vuesEl.classList.contains("repliee");
    vuesEl.classList.toggle("repliee", replie);
    (ev.currentTarget as HTMLElement).setAttribute("aria-expanded", String(!replie));
    if (replie) fermerMenus();
    try {
      localStorage.setItem(CLE_VUES_REPLIEES, replie ? "1" : "0");
    } catch {
      /* stockage indisponible */
    }
  });
  function memoriser(): void {
    ecrireVues(vues);
    dessinerVues();
  }
  let minuterieMsg = 0;
  function message(texte: string, annuler?: () => void): void {
    msgVues.innerHTML = esc(texte) + (annuler ? ' <button type="button" class="at-lien">Annuler</button>' : "");
    msgVues.hidden = false;
    msgVues.querySelector("button")?.addEventListener("click", () => {
      annuler!();
      msgVues.hidden = true;
    });
    clearTimeout(minuterieMsg);
    minuterieMsg = window.setTimeout(() => (msgVues.hidden = true), 6000);
  }
  function fermerMenus(): void {
    menuVues.hidden = menuVue.hidden = true;
    q<HTMLElement>(".at-vues-menu-btn").setAttribute("aria-expanded", "false");
  }
  function ouvrirFormulaire(nom: string, index: number | null): void {
    renommage = index;
    formVue.hidden = false;
    nomVue.value = nom;
    nomVue.focus();
    nomVue.select();
  }
  q<HTMLButtonElement>(".at-vues-plus").addEventListener("click", () => {
    fermerMenus();
    if (vuesEl.classList.contains("repliee")) q<HTMLButtonElement>(".at-vues-titre").click();
    ouvrirFormulaire(`Vue ${vues.length + 1}`, null);
  });
  formVue.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const nom = nomVue.value.trim();
    if (!nom) return;
    if (renommage === null) {
      vues.push(capturerVue(nom));
      vueActive = vues.length - 1;
      message(`Vue « ${nom} » enregistrée.`);
    } else vues[renommage].nom = nom;
    formVue.hidden = true;
    memoriser();
  });
  q<HTMLButtonElement>("[data-vues-annuler]").addEventListener("click", () => (formVue.hidden = true));
  listeVues.addEventListener("click", (ev) => {
    const cible = ev.target as HTMLElement;
    const b = cible.closest<HTMLElement>("[data-vue-i]");
    const m = cible.closest<HTMLElement>("[data-vue-menu]");
    if (b) {
      fermerMenus();
      const i = Number(b.dataset.vueI);
      appliquerVue(vues[i]);
      vueActive = i;
      dessinerVues();
    } else if (m) {
      const i = Number(m.dataset.vueMenu);
      const ouvert = !menuVue.hidden && vueMenu === i;
      fermerMenus();
      if (ouvert) return;
      vueMenu = i;
      menuVue.querySelector<HTMLButtonElement>('[data-vue-action="gauche"]')!.disabled = i === 0;
      const r = m.getBoundingClientRect(), base = vuesEl.getBoundingClientRect();
      menuVue.style.top = `${r.bottom - base.top + 4}px`;
      menuVue.style.left = `${Math.max(8, Math.min(r.left - base.left, base.width - 230))}px`;
      menuVue.hidden = false;
    }
  });
  menuVue.addEventListener("click", (ev) => {
    const action = (ev.target as HTMLElement).closest<HTMLElement>("[data-vue-action]")?.dataset.vueAction;
    const i = vueMenu;
    fermerMenus();
    if (!action || !vues[i]) return;
    if (action === "maj") {
      vues[i] = capturerVue(vues[i].nom);
      vueActive = i;
      message(`Vue « ${vues[i].nom} » mise à jour.`);
    } else if (action === "renommer") return ouvrirFormulaire(vues[i].nom, i);
    else if (action === "gauche" && i > 0) {
      [vues[i - 1], vues[i]] = [vues[i], vues[i - 1]];
      if (vueActive === i) vueActive = i - 1;
      else if (vueActive === i - 1) vueActive = i;
    } else if (action === "supprimer") {
      const [retiree] = vues.splice(i, 1);
      if (vueActive === i) vueActive = null;
      else if (vueActive !== null && vueActive > i) vueActive--;
      message(`Vue « ${retiree.nom} » supprimée.`, () => {
        vues.splice(i, 0, retiree);
        memoriser();
      });
    }
    memoriser();
  });
  q<HTMLButtonElement>(".at-vues-menu-btn").addEventListener("click", (ev) => {
    const ouvert = menuVues.hidden;
    fermerMenus();
    menuVues.hidden = !ouvert;
    (ev.currentTarget as HTMLElement).setAttribute("aria-expanded", String(ouvert));
  });
  menuVues.addEventListener("click", (ev) => {
    const action = (ev.target as HTMLElement).closest<HTMLElement>("[data-vues-action]")?.dataset.vuesAction;
    fermerMenus();
    if (action === "exporter") {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(exporterVues(vues));
      a.download = `vues-atelier-${today()}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } else if (action === "importer") fichierVues.click();
    else if (action === "depart") {
      const noms = new Set(vues.map((v) => v.nom));
      const ajout = vuesDeDepart(idsCouches).filter((v) => !noms.has(v.nom));
      vues.push(...ajout);
      memoriser();
      message(ajout.length ? `${ajout.length} vue${ajout.length > 1 ? "s" : ""} de départ ajoutée${ajout.length > 1 ? "s" : ""}.` : "Les vues de départ sont déjà là.");
    }
  });
  fichierVues.addEventListener("change", async () => {
    const f = fichierVues.files?.[0];
    fichierVues.value = "";
    if (!f) return;
    try {
      const lues = lireExport(await f.text());
      // Même nom : la vue importée remplace l'ancienne.
      for (const v of lues) {
        const k = vues.findIndex((x) => x.nom === v.nom);
        if (k >= 0) vues[k] = v;
        else vues.push(v);
      }
      memoriser();
      message(`${lues.length} vue${lues.length > 1 ? "s" : ""} importée${lues.length > 1 ? "s" : ""}.`);
    } catch {
      message("Fichier non reconnu : exportez-le depuis l'atelier (format JSON).");
    }
  });
  document.addEventListener("click", (ev) => {
    if (!(ev.target as HTMLElement).closest(".at-vues-menu, .at-vue-menu, .at-vues-menu-btn, [data-vue-menu]")) fermerMenus();
  });
  // Un réglage fait à la main fait quitter la vue active (les actions rejouées par une vue ne sont pas « de confiance »).
  const quitterVue = (ev: Event) => {
    if (!ev.isTrusted || vueActive === null || (ev.target as HTMLElement).closest(".at-vues, .at-famille-btn, .at-leg")) return;
    vueActive = null;
    dessinerVues();
  };
  for (const zone of [q<HTMLElement>(".at-familles"), q<HTMLElement>(".at-mode"), focaleEl, q<HTMLElement>(".at-coupe")]) {
    zone.addEventListener("change", quitterVue);
    zone.addEventListener("click", quitterVue);
    zone.addEventListener("input", quitterVue);
  }
  dessinerVues();

  // --- Relief 3D -----------------------------------------------------------------
  // Terrain en vue 3D seulement : en 2D le plan reste orthogonal et l'ombrage suffit.
  function majTerrain(): void {
    const actif = etat.get("relief")!.actif && mode3d;
    const courant = map.getTerrain();
    if (actif && (!courant || courant.exaggeration !== exag)) map.setTerrain({ source: "dem", exaggeration: exag });
    if (!actif && courant) map.setTerrain(null);
    poserSurSol();
  }
  /** Arbres et course du soleil posés sur le terrain (altitudes lues une fois les tuiles chargées). */
  let minuterieSol = 0;
  let cleSol = "";
  function poserSurSol(): void {
    clearTimeout(minuterieSol);
    if (!map.getTerrain()) {
      if (cleSol === "") return;
      cleSol = "";
      coucheArbres.setSol(null);
      coucheCanopee3D.setSol(null);
      coucheBati3D.setSol(null);
      coucheContours3D.setSol(null);
      coucheMaquette.setSol(null);
      coucheCourse.setAltitude(0);
      return;
    }
    minuterieSol = window.setTimeout(() => {
      if (!map.getTerrain() || !site) return;
      const alt = (lon: number, lat: number) => map.queryTerrainElevation([lon, lat]);
      // On ne repose que si le terrain chargé a changé (sinon boucle : reposer redessine, donc « idle »).
      const d = 0.002;
      const cle = [[0, 0], [d, 0], [-d, 0], [0, d], [0, -d]].map(([a, b]) => Math.round((alt(site!.lon + a, site!.lat + b) ?? 0) * 2)).join(",") + `|${exag}`;
      if (cle === cleSol) return;
      cleSol = cle;
      coucheArbres.setSol(alt);
      coucheCanopee3D.setSol(alt);
      coucheBati3D.setSol(alt);
      coucheContours3D.setSol(alt);
      coucheMaquette.setSol(alt);
      coucheCourse.setAltitude(alt(site.lon, site.lat) ?? 0);
    }, 300);
  }
  /** Source réellement utilisée par le terrain et l'ombrage, d'après les tuiles fines reçues. */
  function majTexteRelief(): void {
    if (!etat.get("relief")!.actif) return;
    const { tuiles, lidar } = statsRelief;
    const part = tuiles ? lidar / tuiles : 0;
    const t =
      sourceAlt === "rgealti"
        ? "Terrain et ombrage : RGE ALTI 1 m."
        : !tuiles
          ? "Terrain et ombrage : LiDAR HD 50 cm (complété par le RGE ALTI hors couverture)."
          : part > 0.995
            ? "Terrain et ombrage : LiDAR HD 50 cm (grille de ≈ 0,9 m au zoom le plus fin)."
            : part > 0.005
              ? `Terrain et ombrage : LiDAR HD sur ${Math.round(part * 100)} % de la vue, complété par le RGE ALTI 1 m.`
              : "LiDAR HD pas encore publié ici : terrain et ombrage sur le RGE ALTI 1 m.";
    if (t !== texteRelief) etatCouche("relief", (texteRelief = t));
  }
  map.on("idle", () => {
    if (map.getTerrain()) poserSurSol();
    majCoupe3D();
    majTexteRelief();
  });
  root.querySelectorAll<HTMLButtonElement>("[data-exag]").forEach((b) =>
    b.addEventListener("click", async () => {
      exag = Number(b.dataset.exag) as typeof exag;
      root.querySelectorAll("[data-exag]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      await pret;
      majTerrain();
    }),
  );

  // --- Courbes de niveau -------------------------------------------------------------
  let demandeCourbes = 0;
  async function dessinerCourbes(): Promise<void> {
    if (!site || !etat.get("courbes")!.actif) return;
    const ctx = site;
    const n = ++demandeCourbes;
    etatCouche("courbes", "Calcul…");
    try {
      const demi = Math.min(1500, Math.max(400, (ctx.radiusM ?? 150) * 1.5));
      const c = await calculerCourbes(ctx.lat, ctx.lon, demi, pasCourbes, sourceAlt);
      if (n !== demandeCourbes || site !== ctx) return;
      (map.getSource("courbes") as maplibregl.GeoJSONSource).setData(c.geojson);
      const fr = (v: number) => v.toLocaleString("fr-FR", { maximumFractionDigits: 1 });
      etatCouche(
        "courbes",
        c.geojson.features.length
          ? `Équidistance ${fr(c.equidistance)} m · altitudes de ${fr(c.min)} à ${fr(c.max)} m sur un carré de ${fr((2 * demi) / 1000)} km de côté · ` +
            (sourceAlt === "lidar"
              ? c.partLidar > 0.995
                ? `LiDAR HD, grille de ${fr(c.pasM)} m.`
                : c.partLidar > 0.005
                  ? `LiDAR HD sur ${Math.round(c.partLidar * 100)} % de l'emprise, complété par le RGE ALTI, grille de ${fr(c.pasM)} m.`
                  : "LiDAR HD pas encore publié ici : RGE ALTI."
              : `RGE ALTI, grille de ${fr(c.pasM)} m.`) +
            (c.manquantes ? ` Courbes incomplètes : ${c.manquantes} tuile(s) d'altitudes refusée(s) par l'IGN, réactiver la couche pour compléter.` : "")
          : "Pas d'altitude disponible ici.",
      );
    } catch {
      if (n === demandeCourbes) etatCouche("courbes", "Altitudes indisponibles (service de l'IGN). Réessayer en réactivant la couche.");
    }
  }
  root.querySelectorAll<HTMLButtonElement>("[data-courbes]").forEach((b) =>
    b.addEventListener("click", async () => {
      const v = b.dataset.courbes!;
      pasCourbes = (v === "auto" ? "auto" : Number(v)) as typeof pasCourbes;
      root.querySelectorAll("[data-courbes]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      await pret;
      void dessinerCourbes();
    }),
  );

  // Source des altitudes (terrain 3D, ombrage, courbes et coupes) : trois jeux de boutons, synchronisés.
  root.querySelectorAll<HTMLButtonElement>("[data-alt]").forEach((b) =>
    b.addEventListener("click", async () => {
      const avant = sourceAlt;
      sourceAlt = b.dataset.alt as SourceAlt;
      root.querySelectorAll("[data-alt]").forEach((x) => x.setAttribute("aria-pressed", String(x.getAttribute("data-alt") === sourceAlt)));
      await pret;
      if (sourceAlt !== avant) {
        // Terrain et ombrage rechargés depuis la nouvelle source ; arbres reposés sur le nouveau sol.
        statsRelief.tuiles = statsRelief.lidar = 0;
        texteRelief = "";
        for (const id of ["dem", "dem-ombrage"]) (map.getSource(id) as maplibregl.RasterDEMTileSource | undefined)?.setTiles([tuilesRelief(sourceAlt)]);
        cleSol = "";
        majTexteRelief();
      }
      void dessinerCourbes();
      if (profil) void tracerCoupe();
    }),
  );

  // --- Coupe de terrain ---------------------------------------------------------------
  const coupeBtn = q<HTMLButtonElement>(".at-coupe-btn");
  const coupeAide = q<HTMLElement>(".at-coupe-aide");
  const coupeEl = q<HTMLElement>(".at-coupe");
  const coupeProfil = q<HTMLElement>(".at-coupe-profil");
  const coupeBulle = q<HTMLElement>(".at-coupe-bulle");
  let trace: "aucun" | "A" | "B" = "aucun";
  /** Clic qui vient de poser un point de coupe : pas de fiche d'information pour lui. */
  let evtCoupe: Event | null = null;
  let ptA: [number, number] | null = null, ptB: [number, number] | null = null;
  let profil: Profil | null = null;
  let dessin: ReturnType<typeof dessinerProfil> | null = null;
  let exagCoupe: ExagCoupe = "auto";
  let batiCoupe = true;
  let sursolCoupe = true;
  let profondeurCoupe = 30;
  let hauteurProfil = 200;
  try {
    hauteurProfil = Math.max(140, Math.min(900, Number(localStorage.getItem("atelier:coupe-hauteur")) || 200));
  } catch {
    /* valeur par défaut */
  }
  let demandeCoupe = 0;
  const marqueur = (lettre: string) => {
    const el = document.createElement("div");
    el.className = "at-coupe-pt";
    el.textContent = lettre;
    const mk = new maplibregl.Marker({ element: el, draggable: true });
    mk.on("dragend", () => {
      const { lng, lat } = mk.getLngLat();
      if (lettre === "A") ptA = [lng, lat];
      else ptB = [lng, lat];
      void tracerCoupe();
    });
    return mk;
  };
  const mkA = marqueur("A"), mkB = marqueur("B");
  const frc = (v: number, dec = 1) => v.toLocaleString("fr-FR", { maximumFractionDigits: dec });
  const signe = (v: number, dec = 1) => `${v >= 0 ? "+" : "−"}${frc(Math.abs(v), dec)}`;

  function donneesCoupe(curseur?: [number, number]): GeoJSON.FeatureCollection {
    const f: GeoJSON.Feature[] = [];
    if (ptA && ptB) f.push({ type: "Feature", properties: { apercu: !profil }, geometry: { type: "LineString", coordinates: [ptA, ptB] } });
    if (profil) {
      const ok = profil.points.filter((p) => Number.isFinite(p.z));
      const zA = ok[0].z, zB = ok[ok.length - 1].z;
      // Comme sur le profil : pas d'étiquette collée à A ou à B.
      const loin = (q: { d: number }) => q.d > profil!.longueur * 0.08 && q.d < profil!.longueur * 0.92;
      if (loin(profil.haut) && profil.haut.z - Math.max(zA, zB) > 0.2) f.push({ type: "Feature", properties: { role: "haut", label: `▲ ${frc(profil.haut.z)} m` }, geometry: { type: "Point", coordinates: [profil.haut.lon, profil.haut.lat] } });
      if (loin(profil.bas) && Math.min(zA, zB) - profil.bas.z > 0.2) f.push({ type: "Feature", properties: { role: "bas", label: `▼ ${frc(profil.bas.z)} m` }, geometry: { type: "Point", coordinates: [profil.bas.lon, profil.bas.lat] } });
    }
    if (curseur) f.push({ type: "Feature", properties: { role: "curseur" }, geometry: { type: "Point", coordinates: curseur } });
    return { type: "FeatureCollection", features: f };
  }
  const majCarteCoupe = (curseur?: [number, number]) => (map.getSource("coupe") as maplibregl.GeoJSONSource | undefined)?.setData(donneesCoupe(curseur));

  function placerPanneauCoupe(): void {
    // Au-dessus du panneau du soleil quand il est ouvert.
    coupeEl.style.bottom = soleilPanel.hidden ? "" : `${soleilPanel.offsetHeight + 46}px`;
  }
  new MutationObserver(placerPanneauCoupe).observe(soleilPanel, { attributes: true, attributeFilter: ["hidden"] });

  function commencerCoupe(): void {
    fermerCoupe();
    if (placementMaquette) finirPlacementMaquette();
    if (etape !== "aucun") finirCalage(true);
    trace = "A";
    coupeBtn.setAttribute("aria-pressed", "true");
    coupeAide.hidden = false;
    coupeAide.firstChild!.textContent = "Cliquez le point A ";
    map.getCanvas().style.cursor = "crosshair";
  }
  /** Plan de coupe dressé en 3D, posé sur le terrain affiché (re-posé quand le relief change). */
  let cleCoupe3D = "";
  function majCoupe3D(forcer = false): void {
    const visible = !!profil && mode3d && !coupeEl.hidden;
    if (map.getLayer("coupe-3d")) map.setLayoutProperty("coupe-3d", "visibility", visible ? "visible" : "none");
    if (!visible || !profil) {
      if (cleCoupe3D) coucheCoupe3D.setCoupe(null);
      cleCoupe3D = "";
      return;
    }
    const p = profil;
    const n = Math.min(240, p.points.length);
    const relief = !!map.getTerrain();
    const pts = Array.from({ length: n }, (_, k) => {
      const q = p.points[Math.round((k * (p.points.length - 1)) / (n - 1))];
      return { lon: q.lon, lat: q.lat, d: q.d, sol: relief ? (map.queryTerrainElevation([q.lon, q.lat]) ?? 0) : 0 };
    });
    const cle = `${p.a}|${p.b}|${batiCoupe}|${pts.filter((_, k) => k % 30 === 0).map((x) => Math.round(x.sol * 2)).join(",")}`;
    if (!forcer && cle === cleCoupe3D) return; // évite la boucle « idle » → redessin → « idle »
    cleCoupe3D = cle;
    const brut = p.longueur / 8;
    const puiss = 10 ** Math.floor(Math.log10(brut));
    const pasR = [1, 2, 2.5, 5, 10].map((m) => m * puiss).find((v) => v >= brut) ?? 10 * puiss;
    coucheCoupe3D.setCoupe({ points: pts, longueur: p.longueur, batiments: batiCoupe ? p.batiments.map((b) => ({ d0: b.d0, d1: b.d1, h: b.h })) : [], pas: pasR });
  }

  function fermerCoupe(): void {
    trace = "aucun";
    ptA = ptB = null;
    profil = dessin = null;
    demandeCoupe++;
    mkA.remove();
    mkB.remove();
    coupeEl.hidden = true;
    majCoupe3D();
    coupeAide.hidden = true;
    coupeBtn.setAttribute("aria-pressed", "false");
    map.getCanvas().style.cursor = "";
    majCarteCoupe();
  }
  coupeBtn.addEventListener("click", () => (trace !== "aucun" || profil || ptA ? fermerCoupe() : commencerCoupe()));
  q<HTMLButtonElement>("[data-coupe-nouvelle]").addEventListener("click", commencerCoupe);
  q<HTMLButtonElement>("[data-coupe-fermer]").addEventListener("click", fermerCoupe);
  q<HTMLButtonElement>("[data-coupe-reduire]").addEventListener("click", (ev) => {
    const reduite = coupeEl.classList.toggle("reduite");
    const b = ev.currentTarget as HTMLButtonElement;
    b.textContent = reduite ? "+" : "–";
    b.setAttribute("aria-expanded", String(!reduite));
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && trace !== "aucun") fermerCoupe();
    if (ev.key === "Escape" && ajoutCommerce) finirAjoutCommerce();
    else if (ev.key === "Escape" && placementMaquette) finirPlacementMaquette();
    else if (ev.key === "Escape" && calageEnCours()) finirCalage(true);
  });
  map.on("click", (ev) => {
    if (calageEnCours()) {
      evtCoupe = ev.originalEvent; // pas de fiche d'information pour ce clic
      if (ajoutCommerce) clicAjoutCommerce(ev.lngLat.lng, ev.lngLat.lat);
      else if (placementMaquette) clicPlacementMaquette(ev.lngLat.lng, ev.lngLat.lat);
      else clicCalage(ev.lngLat.lng, ev.lngLat.lat);
      return;
    }
    if (choixParcelles && trace === "aucun") {
      choixParcelles(ev.lngLat.lat, ev.lngLat.lng);
      return;
    }
    if (trace !== "aucun") evtCoupe = ev.originalEvent;
    if (trace === "A") {
      ptA = [ev.lngLat.lng, ev.lngLat.lat];
      mkA.setLngLat(ptA).addTo(map);
      trace = "B";
      coupeAide.firstChild!.textContent = "Cliquez le point B ";
    } else if (trace === "B") {
      ptB = [ev.lngLat.lng, ev.lngLat.lat];
      if (distanceM(ptA!, ptB) < 2) return;
      mkB.setLngLat(ptB).addTo(map);
      trace = "aucun";
      coupeAide.hidden = true;
      map.getCanvas().style.cursor = "";
      void tracerCoupe();
    }
  });
  map.on("mousemove", (ev) => {
    if (trace !== "B" || !ptA) return;
    ptB = [ev.lngLat.lng, ev.lngLat.lat];
    majCarteCoupe();
  });

  async function tracerCoupe(): Promise<void> {
    if (!ptA || !ptB) return;
    const n = ++demandeCoupe;
    profil = null;
    majCarteCoupe();
    coupeEl.hidden = false;
    placerPanneauCoupe();
    q<HTMLElement>(".at-coupe-chiffres").innerHTML = `<span class="at-note">Lecture des altitudes…</span>`;
    coupeProfil.querySelector("svg")?.remove();
    try {
      // Bâtiments : ceux du périmètre, chargés au besoin.
      if (!dernierBati && site) void chargerCouche("bati");
      if (!derniersArbres && site) void chargerCouche("arbres");
      const p = await calculerProfil(ptA, ptB, sourceAlt, dernierBati);
      if (n !== demandeCoupe) return;
      profil = p;
      afficherCoupe();
      majCarteCoupe();
      majCoupe3D(true);
    } catch (e) {
      if (n !== demandeCoupe) return;
      q<HTMLElement>(".at-coupe-chiffres").innerHTML = `<span class="at-note">${esc(e instanceof Error && e.message === "Coupe trop courte" ? "Coupe trop courte." : "Altitudes indisponibles (service de l'IGN). Déplacez un point pour réessayer.")}</span>`;
    }
  }
  function afficherCoupe(): void {
    if (!profil) return;
    const p = profil;
    const chiffre = (titre: string, valeur: string, detail = "") => `<div><span>${titre}</span><b>${valeur}</b>${detail ? `<i>${detail}</i>` : ""}</div>`;
    const ok = p.points.filter((x) => Number.isFinite(x.z));
    q<HTMLElement>(".at-coupe-chiffres").innerHTML = [
      chiffre("Longueur", p.longueur >= 1000 ? `${frc(p.longueur / 1000, 2)} km` : `${frc(p.longueur, 0)} m`),
      chiffre("Dénivelé A → B", `${signe(p.denivele)} m`, `${frc(ok[0].z)} → ${frc(ok[ok.length - 1].z)} m`),
      chiffre("Montée · descente", `${signe(p.montee, 0)} · ${signe(-p.descente, 0)} m`, "cumulées"),
      chiffre("Pente moyenne", `${signe(p.penteMoy)} %`),
      chiffre("Pente max", `${frc(p.penteMax.pct)} %`, `à ${frc(p.penteMax.d, 0)} m de A`),
      chiffre("Point haut · bas", `${frc(p.haut.z)} · ${frc(p.bas.z)} m`, `écart ${frc(p.haut.z - p.bas.z)} m`),
    ].join("");
    const lidarTxt =
      p.source === "rgealti"
        ? "RGE ALTI® (IGN, 1 m)"
        : p.partLidar > 0.995
          ? "LiDAR HD (IGN, MNT 50 cm)"
          : p.partLidar > 0.005
            ? `LiDAR HD sur ${Math.round(p.partLidar * 100)} % du tracé, complété par le RGE ALTI®`
            : "LiDAR HD pas encore publié ici : RGE ALTI® (1 m)";
    const nb = p.batiments.length;
    q<HTMLElement>(".at-coupe-source").textContent =
      `Altitudes : ${lidarTxt}, un point tous les ${frc(p.pas, 2)} m. ` +
      (batiCoupe
        ? dernierBati
          ? `${nb} bâtiment${nb > 1 ? "s" : ""} coupé${nb > 1 ? "s" : ""} (BD TOPO®, hauteur depuis le point bas du terrain ; pointillés : hauteur supposée). Bâti chargé dans le périmètre d'analyse seulement.`
          : "Bâti : activez la couche Bâtiments (périmètre d'analyse)."
        : "") +
      (sursolCoupe && p.source === "lidar"
        ? p.sursol
          ? " Vert : sursol LiDAR HD (MNS) de plus de 2 m hors bâti coupé, surtout la végétation haute."
          : " Sursol LiDAR pas encore publié ici."
        : "") +
      (profondeurCoupe
        ? ` Au-delà du plan (${profondeurCoupe} m, estompés avec la distance) : bâti BD TOPO® du périmètre${derniersArbres ? ", arbres OpenStreetMap (pointillés : taille supposée)" : ""}.`
        : "") +
      (p.manquantes ? ` ${p.manquantes} tuile(s) d'altitudes refusée(s) : profil incomplet.` : "");
    // Sens du regard : à gauche de A → B.
    const cosA = Math.cos((p.a[1] * Math.PI) / 180);
    const az = (Math.atan2((p.b[0] - p.a[0]) * cosA, p.b[1] - p.a[1]) * 180) / Math.PI;
    const regard = (((az - 90) % 360) + 360) % 360;
    const DIRS = ["le nord", "le nord-est", "l'est", "le sud-est", "le sud", "le sud-ouest", "l'ouest", "le nord-ouest"];
    q<HTMLElement>(".at-coupe-regard").textContent = `Regard vers ${DIRS[Math.round(regard / 45) % 8]}`;
    redessinerProfil();
  }
  function redessinerProfil(): void {
    if (!profil) return;
    const W = Math.max(320, coupeProfil.clientWidth), H = hauteurProfil;
    dessin = dessinerProfil(profil, W, H, optionsDessin(), COULEURS_ECRAN);
    coupeProfil.querySelector("svg")?.remove();
    coupeProfil.insertAdjacentHTML("afterbegin", dessin.svg);
  }
  function optionsDessin() {
    const arriere = profil && (profondeurCoupe || derniersArbres) ? vuAuDela(profil, profondeurCoupe, dernierBati, derniersArbres?.arbres) : null;
    return { exag: exagCoupe, bati: batiCoupe, sursol: sursolCoupe, arriere };
  }
  new ResizeObserver(() => redessinerProfil()).observe(coupeProfil);
  // Hauteur du profil : poignée en haut du panneau (retenue).
  coupeProfil.style.height = `${hauteurProfil}px`;
  q<HTMLElement>(".at-coupe-poignee").addEventListener("pointerdown", (ev) => {
    const poignee = ev.currentTarget as HTMLElement;
    poignee.setPointerCapture(ev.pointerId);
    const y0 = ev.clientY, h0 = hauteurProfil;
    const max = Math.max(200, (canvasEl.parentElement?.clientHeight ?? 800) * 0.75 - 140);
    const bouger = (e: PointerEvent) => {
      hauteurProfil = Math.round(Math.max(140, Math.min(max, h0 + (y0 - e.clientY))));
      coupeProfil.style.height = `${hauteurProfil}px`;
    };
    const finir = () => {
      poignee.removeEventListener("pointermove", bouger);
      try {
        localStorage.setItem("atelier:coupe-hauteur", String(hauteurProfil));
      } catch {
        /* rien */
      }
    };
    poignee.addEventListener("pointermove", bouger);
    poignee.addEventListener("pointerup", finir, { once: true });
  });
  coupeProfil.addEventListener("mousemove", (ev) => {
    if (!profil || !dessin) return;
    const r = coupeProfil.getBoundingClientRect();
    const d = dessin.xVersD(ev.clientX - r.left);
    if (d < 0 || d > profil.longueur) {
      coupeBulle.hidden = true;
      majCarteCoupe();
      return;
    }
    const pt = profil.points[Math.min(profil.points.length - 1, Math.round(d / profil.pas))];
    if (!Number.isFinite(pt.z)) return;
    const pente = penteEn(profil, pt.d);
    coupeBulle.hidden = false;
    coupeBulle.innerHTML = `<b>${frc(pt.z)} m</b> · à ${frc(pt.d, 0)} m de A${Number.isFinite(pente) ? ` · pente ${signe(pente)} %` : ""}`;
    const x = dessin.dVersX(pt.d);
    coupeBulle.style.left = `${Math.min(r.width - coupeBulle.offsetWidth - 4, Math.max(4, x - coupeBulle.offsetWidth / 2))}px`;
    coupeBulle.style.top = `${Math.max(2, dessin.zVersY(pt.z) - 34)}px`;
    coupeProfil.style.setProperty("--curseur", `${x}px`);
    coupeProfil.classList.add("survol");
    majCarteCoupe([pt.lon, pt.lat]);
  });
  coupeProfil.addEventListener("mouseleave", () => {
    coupeBulle.hidden = true;
    coupeProfil.classList.remove("survol");
    majCarteCoupe();
  });
  root.querySelectorAll<HTMLButtonElement>("[data-coupe-exag]").forEach((b) =>
    b.addEventListener("click", () => {
      const v = b.dataset.coupeExag!;
      exagCoupe = (v === "auto" ? "auto" : Number(v)) as ExagCoupe;
      root.querySelectorAll("[data-coupe-exag]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      redessinerProfil();
    }),
  );
  q<HTMLInputElement>("[data-coupe-sursol]").addEventListener("change", (ev) => {
    sursolCoupe = (ev.target as HTMLInputElement).checked;
    afficherCoupe();
  });
  root.querySelectorAll<HTMLButtonElement>("[data-coupe-prof]").forEach((b) =>
    b.addEventListener("click", () => {
      profondeurCoupe = Number(b.dataset.coupeProf);
      root.querySelectorAll("[data-coupe-prof]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      afficherCoupe();
    }),
  );
  q<HTMLButtonElement>("[data-coupe-inverser]").addEventListener("click", () => {
    if (!ptA || !ptB) return;
    [ptA, ptB] = [ptB, ptA];
    mkA.setLngLat(ptA);
    mkB.setLngLat(ptB);
    void tracerCoupe();
  });
  q<HTMLInputElement>("[data-coupe-bati]").addEventListener("change", (ev) => {
    batiCoupe = (ev.target as HTMLInputElement).checked;
    majCoupe3D(true);
    afficherCoupe();
  });
  const telecharger = (blob: Blob, nom: string) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = nom;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  q<HTMLButtonElement>("[data-coupe-perspective]").addEventListener("click", async (ev) => {
    if (!profil || !site) return;
    const btn = ev.currentTarget as HTMLButtonElement;
    btn.disabled = true;
    try {
      const { ouvrirCoupePerspective } = await import("./vue-coupe-perspective");
      await ouvrirCoupePerspective({
        a: profil.a,
        b: profil.b,
        source: sourceAlt,
        bati: batiCoupe ? dernierBati : null,
        arbres: derniersArbres?.arbres ?? [],
        label: site.label,
        profondeur: profondeurCoupe > 30 ? 200 : 100,
      });
    } finally {
      btn.disabled = false;
    }
  });
  root.querySelectorAll<HTMLButtonElement>("[data-coupe-export]").forEach((b) =>
    b.addEventListener("click", () => {
      if (!profil) return;
      const nom = `coupe-${today()}`;
      if (b.dataset.coupeExport === "csv") telecharger(new Blob(["﻿" + profilCsv(profil)], { type: "text/csv" }), `${nom}.csv`);
      else telecharger(new Blob([dessinerProfil(profil, 1400, Math.round(1400 * (hauteurProfil / Math.max(320, coupeProfil.clientWidth))), optionsDessin(), COULEURS_EXPORT).svg], { type: "image/svg+xml" }), `${nom}.svg`);
    }),
  );

  // --- Isochrones à pied ----------------------------------------------------------------
  let isoPour: SiteContext | null = null;
  async function dessinerIsochrones(): Promise<void> {
    if (!site || !etat.get("isochrones")!.actif || isoPour === site) return;
    const ctx = site;
    isoPour = ctx;
    etatCouche("isochrones", "Calcul des itinéraires…");
    try {
      const r = await calculerIsochrones(ctx.lat, ctx.lon);
      if (site !== ctx) return;
      (map.getSource("isochrones") as maplibregl.GeoJSONSource).setData(r.geojson);
      const fr = (v: number) => v.toLocaleString("fr-FR");
      const parts = DUREES_MIN.map((m) =>
        r.surfaces[m] != null ? `<i style="background:${COULEURS_ISO[m]}"></i>${m} min : ${fr(r.surfaces[m]!)} ha` : `${m} min : non calculé`,
      );
      const p = root.querySelector<HTMLElement>('[data-couche="isochrones"] .at-etat');
      if (p) {
        p.innerHTML = `<span class="at-legende">${parts.map((x) => `<span>${x}</span>`).join("")}</span>Surface atteinte à pied depuis le site.`;
        p.hidden = false;
      }
    } catch {
      isoPour = null;
      if (site === ctx) etatCouche("isochrones", "Service d'itinéraire de l'IGN indisponible. Réessayer en réactivant la couche.");
    }
  }

  // --- Transports en commun (OpenStreetMap) ----------------------------------------------
  let tcPour: SiteContext | null = null;
  let tcModes: ModeTc[] = [];
  async function dessinerTransports(): Promise<void> {
    if (!site || !etat.get("tc")!.actif || tcPour === site) return;
    const ctx = site;
    tcPour = ctx;
    etatCouche("tc", "Lecture des lignes et des arrêts (OpenStreetMap)…");
    try {
      const b = await chargerTransports(ctx.lat, ctx.lon, ctx.radiusM ?? 300);
      if (site !== ctx) return;
      (map.getSource("tc") as maplibregl.GeoJSONSource).setData(b.geojson);
      const modes = (["metro", "tram", "train", "bus"] as ModeTc[]).filter((m) => b.lignes[m].length);
      tcModes = modes;
      etatCouche(
        "tc",
        modes.length
          ? modes.map((m) => `${LIBELLES_MODES[m]} : ${b.lignes[m].join(", ")}`).join(" · ") + ` — ${b.arrets} arrêt${b.arrets > 1 ? "s" : ""} dans le secteur.`
          : b.arrets
            ? `Aucune ligne renseignée dans OpenStreetMap ; ${b.arrets} arrêt${b.arrets > 1 ? "s" : ""}.`
            : "Aucune ligne ni aucun arrêt renseignés dans OpenStreetMap sur le secteur (ce qui ne prouve pas leur absence).",
      );
    } catch {
      tcPour = null;
      if (site === ctx) etatCouche("tc", "OpenStreetMap (Overpass) ne répond pas. Réessayer en réactivant la couche.");
    }
  }
  map.on("click", "tc-arrets", (ev) => {
    if (choixParcelles || calageEnCours() || trace !== "aucun" || ev.originalEvent === evtCoupe) return;
    const p = ev.features?.[0]?.properties as { nom?: string; mode?: ModeTc } | undefined;
    if (!p) return;
    new maplibregl.Popup({ closeButton: false, maxWidth: "240px" })
      .setLngLat(ev.lngLat)
      .setHTML(`<strong>${esc(p.nom || "Arrêt sans nom")}</strong><br>${LIBELLES_MODES[p.mode ?? "bus"]}`)
      .addTo(map);
  });

  // --- Température de surface (Landsat) --------------------------------------------------
  let lstPour: SiteContext | null = null;
  let lstScenes: SceneLandsat[] = [];
  let lstInfo: { date: Date; plateforme: string; minC: number; maxC: number; moyenneC: number } | null = null;
  const selectLst = q<HTMLSelectElement>("[data-lst-scene]");
  function carreAnalyse(ctx: SiteContext): [number, number][] {
    const r = Math.max(150, ctx.radiusM ?? 300);
    const dLat = r / 110_540, dLon = r / (111_320 * Math.cos((ctx.lat * Math.PI) / 180));
    return [[ctx.lon - dLon, ctx.lat - dLat], [ctx.lon + dLon, ctx.lat - dLat], [ctx.lon + dLon, ctx.lat + dLat], [ctx.lon - dLon, ctx.lat + dLat], [ctx.lon - dLon, ctx.lat - dLat]];
  }
  async function afficherSceneLst(ctx: SiteContext, scene: SceneLandsat): Promise<void> {
    etatCouche("lst", `Lecture de la scène du ${datePassage(scene.date)}…`);
    const st = await statsLst(scene.id, carreAnalyse(ctx));
    if (site !== ctx) return;
    // Étalement sur 2 % – 98 % des pixels du secteur, arrondi au degré.
    const a = Math.floor(st.p2C), b = Math.max(a + 2, Math.ceil(st.p98C));
    const url = tuilesLst(scene.id, a, b);
    if (map.getLayer("lst")) map.removeLayer("lst");
    if (map.getSource("lst")) map.removeSource("lst");
    map.addSource("lst", { type: "raster", tiles: [url], tileSize: 256, maxzoom: 14, attribution: "Landsat (USGS/NASA) · Microsoft Planetary Computer" });
    map.addLayer({ id: "lst", type: "raster", source: "lst", paint: { "raster-opacity": etat.get("lst")!.opacite, "raster-fade-duration": 0 } }, "cadastre-aplat");
    appliquer("lst");
    lstInfo = { date: scene.date, plateforme: scene.plateforme, minC: a, maxC: b, moyenneC: st.moyenneC };
    const leg = q<HTMLElement>("[data-lst-legende]");
    leg.innerHTML = `<span class="at-lst-rampe" style="background:linear-gradient(90deg,${RAMPE_LST.join(",")})"></span><span class="at-lst-bornes"><span>${a} °C</span><span>${b} °C</span></span>`;
    leg.hidden = false;
    etatCouche(
      "lst",
      `${scene.plateforme.replace("landsat-", "Landsat ")}, ${datePassage(scene.date)} (passage du satellite). Surface sur le secteur : ` +
        `${st.minC.toLocaleString("fr-FR")} à ${st.maxC.toLocaleString("fr-FR")} °C, moyenne ${st.moyenneC.toLocaleString("fr-FR")} °C (${st.pixels} pixels de 30 m).`,
    );
  }
  async function chargerLst(): Promise<void> {
    if (!site || !etat.get("lst")!.actif || lstPour === site) return;
    const ctx = site;
    lstPour = ctx;
    etatCouche("lst", "Recherche des scènes Landsat d'été peu nuageuses…");
    try {
      lstScenes = await scenesEte(ctx.lat, ctx.lon);
      if (site !== ctx) return;
      if (!lstScenes.length) {
        etatCouche("lst", "Aucune scène Landsat d'été assez dégagée sur les quatre dernières années.");
        return;
      }
      selectLst.innerHTML = lstScenes
        .map((s, k) => `<option value="${k}">${datePassage(s.date).replace(/ à .*/, "")} · ${s.plateforme.replace("landsat-", "L")} · nuages ${s.nuages.toLocaleString("fr-FR")} %</option>`)
        .join("");
      selectLst.disabled = false;
      await afficherSceneLst(ctx, lstScenes[0]);
    } catch {
      lstPour = null;
      if (site === ctx) etatCouche("lst", "Le Planetary Computer (Landsat) ne répond pas. Réessayer en réactivant la couche.");
    }
  }
  selectLst.addEventListener("change", async () => {
    const s = lstScenes[Number(selectLst.value)];
    if (!s || !site) return;
    try {
      await afficherSceneLst(site, s);
    } catch {
      etatCouche("lst", "Scène illisible pour l'instant. Réessayer ou choisir une autre date.");
    }
  });

  // --- Ville du quart d'heure : équipements dans les isochrones --------------------------
  let equipPour: SiteContext | null = null;
  async function dessinerEquipements(): Promise<void> {
    if (!site || !etat.get("equipements")!.actif || equipPour === site) return;
    const ctx = site;
    equipPour = ctx;
    const p = root.querySelector<HTMLElement>('[data-couche="equipements"] .at-etat');
    etatCouche("equipements", "Calcul des isochrones et recensement des équipements…");
    try {
      const iso = await calculerIsochrones(ctx.lat, ctx.lon);
      const r = await recenserEquipements(iso.geojson);
      if (site !== ctx) return;
      (map.getSource("equipements") as maplibregl.GeoJSONSource).setData(r.geojson);
      const presentes = FONCTIONS.filter((f) => r.comptes[f.id][15] > 0).length;
      const a10 = FONCTIONS.filter((f) => r.comptes[f.id][10] > 0).length;
      const lignes = FONCTIONS.map((f) => {
        const c = r.comptes[f.id];
        return `<tr><th><i style="background:${f.couleur}"></i>${f.titre}</th><td>${c[5]}</td><td>${c[10]}</td><td>${c[15]}</td></tr>`;
      }).join("");
      if (p) {
        p.innerHTML =
          `<strong>${presentes} fonction${presentes > 1 ? "s" : ""} sur 6</strong> à moins de 15 min à pied, ${a10} à moins de 10 min.` +
          `<table class="at-quart"><thead><tr><th></th><th>5 min</th><th>10 min</th><th>15 min</th></tr></thead><tbody>${lignes}</tbody></table>` +
          `Nombre d'équipements recensés (cumulé).` +
          (r.manques.includes("OSM") ? ` <strong>OpenStreetMap n'a pas répondu</strong> : commerces, pharmacies, médecins, aires de jeux et arrêts manquent ; réactiver la couche plus tard.` : "") +
          (r.manques.includes("IGN") ? ` <strong>La BD TOPO n'a pas répondu</strong> : écoles, santé, sport, culture, mairies et postes manquent ; réactiver la couche plus tard.` : "");
        p.hidden = false;
      }
    } catch {
      equipPour = null;
      if (site === ctx) etatCouche("equipements", "Isochrones ou OpenStreetMap indisponibles. Réessayer en réactivant la couche.");
    }
  }
  map.on("click", "equipements", (ev) => {
      if (choixParcelles || calageEnCours() || trace !== "aucun" || ev.originalEvent === evtCoupe) return; // tracé d'une coupe en cours
    const f = ev.features?.[0];
    if (!f) return;
    const pr = f.properties as { nom: string; titre: string; minutes: number };
    new maplibregl.Popup({ closeButton: false, maxWidth: "240px" })
      .setLngLat(ev.lngLat)
      .setHTML(`<strong>${pr.nom ? pr.nom.replace(/[<>&]/g, "") : "Sans nom"}</strong><br>${pr.titre} · moins de ${pr.minutes} min à pied<br><small>${(f.properties as { source: string }).source}</small>`)
      .addTo(map);
  });
  map.on("mouseenter", "equipements", () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", "equipements", () => (map.getCanvas().style.cursor = ""));

  // --- Patrimoine (servitudes AC1, AC2, AC4 du GPU) -----------------------------------
  let patrimoinePour: SiteContext | null = null;
  async function dessinerPatrimoine(): Promise<void> {
    if (!site || patrimoinePour === site) return;
    const ctx = site;
    patrimoinePour = ctx;
    const ids = ["patrimoine-mh", "patrimoine-sites", "patrimoine-spr"];
    ids.forEach((c) => etatCouche(c, "Chargement…"));
    try {
      const demi = Math.min(2000, Math.max(800, (ctx.radiusM ?? 150) + 600));
      const r = await fetchPatrimoine(ctx.lat, ctx.lon, demi);
      if (site !== ctx) return;
      (map.getSource("patrimoine") as maplibregl.GeoJSONSource).setData(r.geojson);
      const n = (g: string) => r.geojson.features.filter((f) => f.properties?.genre === g).length;
      const km = (demi * 2) / 1000;
      const zone = `sur un carré de ${km.toLocaleString("fr-FR")} km de côté`;
      etatCouche(
        "patrimoine-mh",
        n("mh")
          ? `${n("mh")} monument(s) historique(s) ${zone}` + (r.plusProche ? `, le plus proche à ${r.plusProche.distanceM} m (${r.plusProche.nom}).` : ".")
          : `Aucun monument historique publié ${zone} (publication sur le GPU encore incomplète).`,
      );
      etatCouche("patrimoine-sites", n("site") ? `${n("site")} site(s) ${zone}.` : `Aucun site classé ou inscrit publié ${zone}.`);
      etatCouche("patrimoine-spr", n("spr") ? `${n("spr")} périmètre(s) ${zone}.` : `Aucun site patrimonial remarquable publié ${zone}.`);
    } catch {
      patrimoinePour = null;
      if (site === ctx) ids.forEach((c) => etatCouche(c, "Géoportail de l'Urbanisme indisponible. Réessayer en réactivant la couche."));
    }
  }
  for (const lid of ["patrimoine-mh", "patrimoine-abords", "patrimoine-sites", "patrimoine-spr"]) {
    map.on("click", lid, (ev) => {
      if (choixParcelles || calageEnCours() || trace !== "aucun" || ev.originalEvent === evtCoupe) return; // tracé d'une coupe en cours
      const f = ev.features?.[0];
      if (!f) return;
      const pr = f.properties as { nom: string; titre: string; type: string };
      const esc = (t: string) => t.replace(/[<>&]/g, "");
      new maplibregl.Popup({ closeButton: false, maxWidth: "260px" })
        .setLngLat(ev.lngLat)
        .setHTML(`<strong>${esc(pr.nom || "Sans nom")}</strong><br>${esc(pr.titre)}${pr.type && pr.type !== pr.titre ? ` · ${esc(pr.type)}` : ""}<br><small>Géoportail de l'Urbanisme</small>`)
        .addTo(map);
    });
  }

  // --- Carroyage Lambert-93 ----------------------------------------------------------
  function dessinerCarroyage(): void {
    if (!site) return;
    const demi = Math.max(600, (site.radiusM ?? 150) * 3);
    (map.getSource("carroyage") as maplibregl.GeoJSONSource).setData(carroyage(site.lat, site.lon, demi, pas));
  }

  // --- Ombres (worker) ------------------------------------------------------------
  const worker = new Worker(new URL("../map3d/shadow-worker.ts", import.meta.url), { type: "module" });
  let site: SiteContext | null = null;
  let demande = 0;
  let enCours = false;
  let enAttente = false;
  let batimentsEnvoyes = false;

  function soleil() {
    if (!site) return null;
    const h = Number(hourInput.value);
    const sun = sunAtLegalTime(site.lat, site.lon, dateInput.value || today(), h);
    coucheCourse.setMoment(dateInput.value || today(), h);
    const tz = sun.utcOffset === 2 ? "heure d'été" : "heure d'hiver";
    const nuit = sun.elevationDeg <= 0.5;
    const l10 = nuit ? 0 : Math.min(10 / Math.tan((sun.elevationDeg * Math.PI) / 180), MAX_SHADOW_M);
    sunInfo.innerHTML = nuit
      ? `<strong>${formatHour(h)}</strong> (${tz}) — soleil sous l'horizon`
      : `<strong>${formatHour(h)}</strong> (${tz}) · soleil à ${sun.elevationDeg.toFixed(0)}° de hauteur,
         azimut ${sun.azimuthDeg.toFixed(0)}° · un bâtiment de 10 m porte ${l10.toFixed(0)} m d'ombre`;
    return sun;
  }
  /**
   * Lumière de la carte calée sur le soleil (ombres actives) : les façades
   * éclairées suivent l'heure et la saison, lumière chaude et rasante au lever,
   * au coucher et en hiver, sombre la nuit. null : éclairage neutre par défaut.
   */
  /**
   * Lumière de la carte calée sur le soleil (ombres actives) : la direction
   * suit toujours le soleil (faces éclairées / à l'ombre). La teinte chaude du
   * soleil bas ne s'applique qu'en coloration « Neutre » : avec Hauteur ou
   * Usage, la lumière reste blanche pour ne pas fausser les couleurs de la
   * légende. Réglages choisis à l'œil dans le Chrome de Cédric le 13/11.
   */
  let dernierSoleil: { azimuthDeg: number; elevationDeg: number } | null = null;
  function eclairer(sun: { azimuthDeg: number; elevationDeg: number } | null): void {
    dernierSoleil = sun;
    if (!sun) {
      map.setLight({ anchor: "viewport", position: [1.15, 210, 30], color: "#ffffff", intensity: 0.35 });
      coucheArbres.setSoleil(null);
      coucheCanopee3D.setSoleil(null);
      coucheBati3D.setSoleil(null);
      coucheMaquette.setSoleil(null);
      return;
    }
    const neutre = coloration === "neutre";
    const el = sun.elevationDeg;
    if (el <= 0.5) {
      map.setLight({ anchor: "map", position: [1.5, sun.azimuthDeg, 80], color: neutre ? "#8a93b8" : "#ffffff", intensity: neutre ? 0.3 : 0.25 });
      coucheArbres.setSoleil({ azimut: sun.azimuthDeg, hauteur: 0, couleur: 0x8a93b8, intensite: 0 });
      coucheCanopee3D.setSoleil({ azimut: sun.azimuthDeg, hauteur: 0, couleur: 0x8a93b8, intensite: 0 });
      coucheBati3D.setSoleil({ azimut: sun.azimuthDeg, hauteur: 0, couleur: 0x8a93b8, intensite: 0 });
      coucheMaquette.setSoleil({ azimut: sun.azimuthDeg, hauteur: 0, couleur: 0x8a93b8, intensite: 0 });
      return;
    }
    const t = Math.min(1, el / 45); // 0 : soleil rasant, 1 : soleil haut
    // Teinte douce : orangé clair au soleil rasant, presque blanc au soleil haut.
    const g = Math.round(214 + 30 * t);
    const b = Math.round(170 + 68 * t);
    const hex = (255 << 16) | (g << 8) | b;
    map.setLight({
      anchor: "map",
      position: [1.5, sun.azimuthDeg, Math.max(5, 90 - el)],
      color: neutre ? `#${hex.toString(16).padStart(6, "0")}` : "#ffffff",
      // Contraste adouci (27/11) : façades à l'ombre gris moyen, plus jamais noires.
      intensity: neutre ? 0.42 + 0.08 * t : 0.4,
    });
    coucheArbres.setSoleil({ azimut: sun.azimuthDeg, hauteur: el, couleur: hex, intensite: t });
    coucheCanopee3D.setSoleil({ azimut: sun.azimuthDeg, hauteur: el, couleur: hex, intensite: t });
    coucheBati3D.setSoleil({ azimut: sun.azimuthDeg, hauteur: el, couleur: hex, intensite: t });
    coucheMaquette.setSoleil({ azimut: sun.azimuthDeg, hauteur: el, couleur: hex, intensite: t });
  }

  // --- Ombre du relief : horizons calculés une fois par site, ombre à l'heure choisie ---
  let horizonRelief: HorizonSite | null = null;
  /** Site et rayon du calcul d'horizons en cours ou fait (pour ne pas le relancer). */
  let reliefDemande: { lat: number; lon: number; r: number; statut: "calcul" | "ok" | "erreur" } | null = null;
  const rayonRelief = (ctx: SiteContext) => ctx.radiusM ?? 150;
  function preparerRelief(ctx: SiteContext): void {
    const r = rayonRelief(ctx);
    if (reliefDemande && reliefDemande.lat === ctx.lat && reliefDemande.lon === ctx.lon && reliefDemande.r === r && reliefDemande.statut !== "erreur") return;
    const d = { lat: ctx.lat, lon: ctx.lon, r, statut: "calcul" as "calcul" | "ok" | "erreur" };
    reliefDemande = d;
    horizonRelief = null;
    workerCumul.postMessage({ kind: "relief", horizon: null, lat0: ctx.lat, lon0: ctx.lon } satisfies ShadowRequest);
    majOmbreRelief();
    horizonsSite(ctx.lat, ctx.lon, r, (t) => {
      if (reliefDemande === d) etatCouche("ombre-relief", t);
    }).then(
      (res) => {
        if (reliefDemande !== d) return;
        d.statut = "ok";
        horizonRelief = res;
        // Copie pour le worker des heures de soleil (la grille reste ici pour l'ombre à l'heure).
        workerCumul.postMessage({ kind: "relief", horizon: res.horizon, lat0: res.lat0, lon0: res.lon0 } satisfies ShadowRequest);
        majOmbreRelief();
        demanderCumul();
      },
      (err) => {
        if (reliefDemande !== d) return;
        d.statut = "erreur";
        etatCouche("ombre-relief", `Relief indisponible pour le moment (${(err as Error).message}) : ombre du terrain non calculée, ce n'est pas une absence de relief.`);
        demanderCumul();
      },
    );
  }
  /** Dessine l'ombre du relief pour le soleil de l'heure choisie. */
  function majOmbreRelief(): void {
    const e = etat.get("ombre-relief")!;
    const hr = horizonRelief;
    if (!e.actif || !site || !hr || hr.lat0 !== site.lat || hr.lon0 !== site.lon) {
      if (map.getLayer("ombre-relief")) map.setLayoutProperty("ombre-relief", "visibility", "none");
      return;
    }
    const sun = sunAtLegalTime(site.lat, site.lon, dateInput.value || today(), Number(hourInput.value));
    const g = hr.horizon;
    const toile = document.createElement("canvas");
    toile.width = g.n;
    toile.height = g.n;
    const c2 = toile.getContext("2d")!;
    const img = c2.createImageData(g.n, g.n);
    let ombre = 0, couverts = 0;
    if (sun.elevationDeg > 0.5) {
      const o = ombreRelief(g, sun.azimuthDeg, sun.elevationDeg);
      for (let k = 0; k < o.length; k++) {
        if (o[k] === 2) continue;
        couverts++;
        if (o[k] === 1) {
          ombre++;
          img.data.set([31, 42, 68, 255], k * 4);
        }
      }
    }
    c2.putImageData(img, 0, 0);
    const mLon = 111_320 * Math.cos((site.lat * Math.PI) / 180);
    const coin = (x: number, y: number): [number, number] => [site!.lon + x / mLon, site!.lat + y / 110_540];
    const d = g.demi;
    const coords: [[number, number], [number, number], [number, number], [number, number]] = [coin(-d, d), coin(d, d), coin(d, -d), coin(-d, -d)];
    const src = map.getSource("ombre-relief") as maplibregl.ImageSource | undefined;
    if (src) src.updateImage({ url: toile.toDataURL(), coordinates: coords });
    else {
      map.addSource("ombre-relief", { type: "image", url: toile.toDataURL(), coordinates: coords });
      map.addLayer({ id: "ombre-relief", type: "raster", source: "ombre-relief", paint: { "raster-opacity": e.opacite, "raster-fade-duration": 0 } }, map.getLayer("ombres") ? "ombres" : "cadastre");
    }
    map.setLayoutProperty("ombre-relief", "visibility", "visible");
    map.setPaintProperty("ombre-relief", "raster-opacity", e.opacite);
    const fr = (v: number) => v.toLocaleString("fr-FR", { maximumFractionDigits: 0 });
    etatCouche(
      "ombre-relief",
      sun.elevationDeg <= 0.5
        ? "Soleil sous l'horizon à cette heure."
        : `${fr(couverts ? (ombre / couverts) * 100 : 0)} % du carré de ${fr(2 * d)} m à l'ombre du relief à cette heure (soleil à ${fr(sun.elevationDeg)}°).` +
            (hr.couverture < 0.98 ? ` Relief connu sur ${fr(hr.couverture * 100)} % des points (RGE ALTI absent ailleurs : non compté).` : ""),
    );
  }

  function demanderOmbres(): void {
    majOmbreRelief();
    const actif = etat.get("ombres")!.actif;
    const s0 = soleil();
    if (actif && s0) {
      eclairer(s0);
      (map.getSource("ombres-arbres") as maplibregl.GeoJSONSource | undefined)?.setData(
        ombresArbres(derniersArbres?.arbres ?? [], s0.azimuthDeg, s0.elevationDeg),
      );
    }
    if (!actif || !batimentsEnvoyes) return;
    const sun = s0;
    if (!sun) return;
    if (enCours) {
      enAttente = true;
      return;
    }
    enCours = true;
    worker.postMessage({ kind: "compute", id: ++demande, elevationDeg: sun.elevationDeg, azimuthDeg: sun.azimuthDeg } satisfies ShadowRequest);
  }
  worker.onmessage = (e: MessageEvent<ShadowResponse>) => {
    if (!("result" in e.data)) return;
    enCours = false;
    if (e.data.id === demande) {
      (map.getSource("ombres") as maplibregl.GeoJSONSource).setData({
        type: "Feature",
        properties: {},
        geometry: { type: "MultiPolygon", coordinates: e.data.result.multiPolygon },
      });
    }
    if (enAttente) {
      enAttente = false;
      demanderOmbres();
    }
  };
  // --- Heures de soleil au sol (second worker : le curseur d'heure reste fluide) ---
  const workerCumul = new Worker(new URL("../map3d/shadow-worker.ts", import.meta.url), { type: "module" });
  let demandeCumul = 0;
  let minuterieCumul = 0;
  /** Canopée LiDAR transmise au worker des heures de soleil, par site. */
  let canopeeSoleil: { ctx: SiteContext; statut: "attente" | "ok" | "absente" | "erreur"; couverturePct?: number; millesime?: string } | null = null;
  /** Ce que porte le dernier calcul demandé (pour le texte affiché avec la carte). */
  let cumulAvecArbres: { feuillus: number } | null = null;
  let cumulAvecRelief = false;
  function preparerCanopeeSoleil(ctx: SiteContext): void {
    if (canopeeSoleil?.ctx === ctx && canopeeSoleil.statut !== "erreur") return;
    canopeeSoleil = { ctx, statut: "attente" };
    canopeePour(ctx).then(
      (c) => {
        if (site !== ctx || canopeeSoleil?.ctx !== ctx) return;
        const s = c.surface;
        workerCumul.postMessage({
          kind: "canopee",
          canopee: { largeur: s.largeur, hauteur: s.hauteur, h: s.h, resineux: s.resineux, ouest: s.ouest, nord: s.nord, pasLon: s.pasLon, pasLat: s.pasLat },
          lat0: ctx.lat,
          lon0: ctx.lon,
        } satisfies ShadowRequest);
        canopeeSoleil = { ctx, statut: "ok", couverturePct: c.couverturePct, millesime: c.millesimeCosia };
        demanderCumul();
      },
      (err) => {
        if (canopeeSoleil?.ctx !== ctx) return;
        const absent = err instanceof Error && /pas encore publié/.test(err.message);
        if (!absent) canopee = null; // nouvel essai possible plus tard
        canopeeSoleil = { ctx, statut: absent ? "absente" : "erreur" };
        workerCumul.postMessage({ kind: "canopee", canopee: null, lat0: ctx.lat, lon0: ctx.lon } satisfies ShadowRequest);
        demanderCumul();
      },
    );
  }
  function demanderCumul(): void {
    if (!site || !batimentsEnvoyes || !etat.get("ensoleillement")!.actif) return;
    if (arbresSoleil) preparerCanopeeSoleil(site);
    clearTimeout(minuterieCumul);
    minuterieCumul = window.setTimeout(() => {
      if (!site) return;
      const jour = dateInput.value || today();
      const avecArbres = arbresSoleil && canopeeSoleil?.ctx === site && canopeeSoleil.statut === "ok";
      cumulAvecArbres = avecArbres ? { feuillus: transmissionFeuillus(jour) } : null;
      const pas: PasSoleil[] = [];
      for (let h = 3; h <= 23; h += 0.25) {
        const s = sunAtLegalTime(site.lat, site.lon, jour, h + 0.125);
        if (s.elevationDeg > 0.5) pas.push({ azimuthDeg: s.azimuthDeg, elevationDeg: s.elevationDeg, dureeH: 0.25 });
      }
      etatCouche("ensoleillement", "Calcul…");
      workerCumul.postMessage({
        kind: "cumul",
        id: ++demandeCumul,
        rayonM: Math.min(site.radiusM ?? 150, 500),
        pas,
        transmission: cumulAvecArbres ? { feuillus: cumulAvecArbres.feuillus, resineux: TRANSMISSION.resineux } : null,
        relief: (cumulAvecRelief = !!horizonRelief && horizonRelief.lat0 === site.lat && horizonRelief.lon0 === site.lon),
      } satisfies ShadowRequest);
    }, 250);
  }
  workerCumul.onmessage = (e: MessageEvent<ShadowResponse>) => {
    if (!("cumul" in e.data) || e.data.id !== demandeCumul || !site) return;
    afficherEnsoleillement(e.data.cumul, site);
  };
  function afficherEnsoleillement(c: CarteEnsoleillement, ctx: SiteContext): void {
    const toile = document.createElement("canvas");
    toile.width = c.nx;
    toile.height = c.ny;
    const g = toile.getContext("2d")!;
    const img = g.createImageData(c.nx, c.ny);
    const rgb = CLASSES_SOLEIL.map((k) => [1, 3, 5].map((o) => parseInt(k.couleur.slice(o, o + 2), 16)));
    let libre = 0, moins2 = 0, plus2 = 0;
    for (let i = 0; i < c.heures.length; i++) {
      const h = c.heures[i];
      if (Number.isNaN(h)) continue;
      libre++;
      if (h < 2) moins2++;
      else plus2++;
      const k = CLASSES_SOLEIL.findIndex((cl) => h < cl.max);
      const [r, v, b] = rgb[k < 0 ? rgb.length - 1 : k];
      img.data.set([r, v, b, 255], i * 4);
    }
    g.putImageData(img, 0, 0);
    const mLon = 111_320 * Math.cos((ctx.lat * Math.PI) / 180);
    const coin = (x: number, y: number): [number, number] => [ctx.lon + x / mLon, ctx.lat + y / 110_540];
    const d = c.demiCote;
    const coords: [[number, number], [number, number], [number, number], [number, number]] = [coin(-d, d), coin(d, d), coin(d, -d), coin(-d, -d)];
    const src = map.getSource("ensoleillement") as maplibregl.ImageSource | undefined;
    if (src) src.updateImage({ url: toile.toDataURL(), coordinates: coords });
    else {
      map.addSource("ensoleillement", { type: "image", url: toile.toDataURL(), coordinates: coords });
      map.addLayer({ id: "ensoleillement", type: "raster", source: "ensoleillement", paint: { "raster-opacity": etat.get("ensoleillement")!.opacite, "raster-fade-duration": 0 } }, "cadastre");
      appliquer("ensoleillement");
    }
    const jour = new Date(`${dateInput.value || today()}T12:00`).toLocaleDateString("fr-FR", { day: "numeric", month: "long" });
    const pct = (n: number) => (libre ? Math.round((n / libre) * 100) : 0);
    etatCouche(
      "ensoleillement",
      `Le ${jour} (jour de ${c.jourH.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} h) : ${pct(plus2)} % du sol libre du périmètre reçoit au moins 2 h de soleil, ${pct(moins2)} % moins de 2 h. Repère : le guide britannique BRE 209 vise au moins 2 h de soleil le 21 mars sur la moitié d'un espace extérieur.` +
        (cumulAvecRelief
          ? " Relief compté (horizon du RGE ALTI en chaque point)."
          : reliefDemande?.statut === "calcul"
            ? " Relief en cours de calcul : carte provisoire sans l'ombre du terrain."
            : " Relief non compté (indisponible pour le moment)."),
    );
    noteArbresSoleil();
  }
  /** Ce que le calcul affiché prend en compte, dit sous la légende. */
  function noteArbresSoleil(): void {
    const p = root.querySelector<HTMLElement>("[data-soleil-arbres-note]");
    if (!p) return;
    const fr = (v: number) => v.toLocaleString("fr-FR", { maximumFractionDigits: 0 });
    const cs = site && canopeeSoleil?.ctx === site ? canopeeSoleil : null;
    if (!arbresSoleil) p.textContent = "Ombres des bâtiments seules : les arbres ne sont pas pris en compte.";
    else if (cumulAvecArbres && cs?.statut === "ok")
      p.textContent =
        `Arbres : canopée mesurée par le LiDAR HD (végétation de 3 m et plus${cs.millesime ? `, essences CoSIA ${cs.millesime}` : ""})` +
        (cs.couverturePct !== undefined && cs.couverturePct < 95 ? `, disponible sur ${fr(cs.couverturePct)} % du cercle` : "") +
        `. Hypothèses (modélisé, non mesuré) : base des houppiers à ${fr(BASE_HOUPPIER * 100)} % de la hauteur ; lumière transmise ${fr(cumulAvecArbres.feuillus * 100)} % sous un feuillu à cette date, ${fr(TRANSMISSION.resineux * 100)} % sous un résineux.`;
    else if (cs?.statut === "attente") p.textContent = "Arbres : lecture du LiDAR HD en cours ; carte provisoire avec les bâtiments seuls.";
    else if (cs?.statut === "absente") p.textContent = "Arbres non pris en compte : LiDAR HD pas encore publié sur ce secteur (ou CoSIA absent). Ce n'est pas une absence d'arbres.";
    else if (cs?.statut === "erreur") p.textContent = "Arbres non pris en compte : LiDAR HD indisponible pour le moment. Ce n'est pas une absence d'arbres.";
    else p.textContent = "";
  }
  root.querySelectorAll<HTMLButtonElement>("[data-soleil-arbres]").forEach((b) =>
    b.addEventListener("click", () => {
      arbresSoleil = b.dataset.soleilArbres === "oui";
      root.querySelectorAll("[data-soleil-arbres]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      try {
        localStorage.setItem("atelier:soleil-arbres", arbresSoleil ? "oui" : "non");
      } catch {
        /* rien */
      }
      noteArbresSoleil();
      demanderCumul();
    }),
  );

  hourInput.addEventListener("input", demanderOmbres);
  dateInput.addEventListener("change", demanderOmbres);
  dateInput.addEventListener("change", demanderCumul);
  root.querySelectorAll<HTMLButtonElement>(".m3d-presets button").forEach((b) =>
    b.addEventListener("click", () => {
      dateInput.value = `${(dateInput.value || today()).slice(0, 4)}-${b.dataset.md}`;
      demanderOmbres();
      demanderCumul();
    }),
  );

  // --- Esquisse importée (image du projet posée sur la carte) ---------------------------
  let esquisse: EsquisseStockee | null = null;
  let urlEsquisse = "";
  /** Image « papier transparent », calculée une fois par image. */
  let papierCache: { source: Blob; rendu: Blob } | null = null;
  /** Calage par deux points : repère sur l'esquisse (s), puis position réelle (c), deux fois. */
  let etape: "aucun" | "s1" | "c1" | "s2" | "c2" = "aucun";
  let calSrc: { u: number; v: number }[] = [];
  let calDst: [number, number][] = [];
  let ancresAvantCalage: [Ancre, Ancre] | null = null;
  const mkCal: maplibregl.Marker[] = [];
  let poignees: maplibregl.Marker[] = [];
  const esqAide = q<HTMLElement>(".at-esq-aide");
  const esqAideTexte = q<HTMLElement>("[data-esq-aide-texte]");
  const esqFichier = q<HTMLInputElement>("[data-esq-fichier]");
  const esqPapier = q<HTMLInputElement>("[data-esq-papier]");
  const btnEsq = (a: string) => q<HTMLButtonElement>(`[data-esq-action="${a}"]`);
  /** Un clic sur la carte est attendu par l'esquisse ou la maquette (pas de fiche d'information). */
  function calageEnCours(): boolean {
    return etape !== "aucun" || placementMaquette || ajoutCommerce;
  }
  const frEsq = (v: number, d = 1) => v.toLocaleString("fr-FR", { maximumFractionDigits: d });

  function placerCoucheEsquisse(): void {
    if (!map.getLayer("esquisse")) return;
    // 2D : au-dessus du bâti et des couches thématiques, sous les repères ;
    // 3D : sous les volumes (posée au sol, elle ne les recouvre pas).
    const avant = mode3d ? "bati-2d" : map.getLayer("bati-lidar-3d") ? "bati-lidar-3d" : "carroyage";
    map.moveLayer("esquisse", avant);
  }
  function majCoordonneesEsquisse(): void {
    if (esquisse) (map.getSource("esquisse") as maplibregl.ImageSource | undefined)?.setCoordinates(coinsEsquisse(esquisse));
  }
  async function afficherEsquisse(): Promise<void> {
    await pret;
    if (!esquisse) {
      if (map.getLayer("esquisse")) map.removeLayer("esquisse");
      if (map.getSource("esquisse")) map.removeSource("esquisse");
      if (urlEsquisse) URL.revokeObjectURL(urlEsquisse);
      urlEsquisse = "";
      return;
    }
    let blob = esquisse.image;
    if (esquisse.papier) {
      if (papierCache?.source !== esquisse.image) papierCache = { source: esquisse.image, rendu: await papierTransparent(esquisse.image) };
      blob = papierCache.rendu;
    }
    const url = URL.createObjectURL(blob);
    const coordinates = coinsEsquisse(esquisse);
    const src = map.getSource("esquisse") as maplibregl.ImageSource | undefined;
    if (src) src.updateImage({ url, coordinates });
    else {
      map.addSource("esquisse", { type: "image", url, coordinates });
      map.addLayer({ id: "esquisse", type: "raster", source: "esquisse", paint: { "raster-opacity": etat.get("esquisse")!.opacite, "raster-fade-duration": 0 } }, "carroyage");
    }
    const ancienne = urlEsquisse;
    urlEsquisse = url;
    if (ancienne) setTimeout(() => URL.revokeObjectURL(ancienne), 5000);
    appliquer("esquisse");
  }
  function majPanneauEsquisse(): void {
    const e = esquisse;
    q<HTMLElement>("[data-esq-vide]").hidden = !!e;
    const nom = q<HTMLElement>("[data-esq-nom]");
    nom.hidden = !e;
    const cal = q<HTMLElement>("[data-esq-calage]");
    cal.hidden = !e;
    for (const a of ["caler", "ajuster", "retirer"]) btnEsq(a).hidden = !e;
    q<HTMLElement>("[data-esq-papier-ligne]").hidden = !e;
    btnEsq("importer").textContent = e ? "Remplacer…" : "Importer une image…";
    if (!e) return;
    nom.textContent = `${e.nom} · ${e.largeur} × ${e.hauteur} px`;
    esqPapier.checked = e.papier;
    const { mParPixel, rotation } = lectureCalage(e);
    const dims = `${frEsq(e.largeur * mParPixel, 0)} × ${frEsq(e.hauteur * mParPixel, 0)} m`;
    cal.textContent =
      e.calage === "provisoire"
        ? `Placement provisoire (${dims}, nord en haut) : calez l'esquisse par 2 points.`
        : `Calée ${e.calage === "fichier" ? `par fichier de géoréférencement (${e.systeme})` : "par 2 points"} : ${frEsq(mParPixel * 100, 1)} cm par pixel, ${dims}, ${Math.abs(rotation) < 0.05 ? "nord en haut" : `rotation ${frEsq(Math.abs(rotation), 1)}° ${rotation > 0 ? "sens horaire" : "sens antihoraire"}`}.`;
  }
  async function sauverEsquisse(): Promise<void> {
    majPanneauEsquisse();
    if (esquisse && !(await ecrireEsquisse(esquisse))) etatCouche("esquisse", "Ce navigateur ne garde pas l'image (navigation privée ou espace plein) : elle sera perdue au rechargement.");
  }
  function cadrerEsquisse(): void {
    if (!esquisse) return;
    const c = coinsEsquisse(esquisse);
    const lons = c.map((p) => p[0]), lats = c.map((p) => p[1]);
    map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: 60, duration: 600, maxZoom: 19 });
  }

  // Import : l'image, avec son fichier de géoréférencement s'il est choisi en même temps.
  btnEsq("importer").addEventListener("click", () => esqFichier.click());
  esqFichier.addEventListener("change", async () => {
    const fichiers = [...(esqFichier.files ?? [])];
    esqFichier.value = "";
    if (!fichiers.length) return;
    const img = fichiers.find((f) => /^image\/(png|jpeg|webp)$/.test(f.type) || /\.(png|jpe?g|webp)$/i.test(f.name));
    const world = fichiers.find((f) => EXT_WORLD.test(f.name));
    if (!img) {
      etatCouche(
        "esquisse",
        fichiers.some((f) => /\.(tiff?|pdf|dwg|dxf|svg)$/i.test(f.name))
          ? "Ce format n'est pas lu : exportez l'esquisse en PNG ou JPEG (avec son .pgw ou .jgw pour un calage automatique)."
          : "Choisissez une image PNG, JPEG ou WebP.",
      );
      return;
    }
    etatCouche("esquisse", "Lecture de l'image…");
    try {
      const p = await preparerImage(img);
      const centre = map.getCenter();
      const pres = site ? { lon: site.lon, lat: site.lat } : { lon: centre.lng, lat: centre.lat };
      let ancres: [Ancre, Ancre] | null = null;
      let calage: EsquisseStockee["calage"] = "provisoire";
      let systeme: string | undefined;
      let msg = p.reduite ? `Image réduite à ${p.largeur} × ${p.hauteur} px (côté maximal 4096 px). ` : "";
      if (world) {
        // Le fichier décrit l'image d'origine : on le lit à ses dimensions, puis on ramène aux pixels gardés.
        const w = ancresDepuisWorld(await world.text(), p.origine.largeur, p.origine.hauteur, pres);
        const k = p.largeur / p.origine.largeur;
        if (w && w.distanceKm < 50) {
          ancres = w.ancres.map((a) => ({ ...a, u: a.u * k, v: a.v * k })) as [Ancre, Ancre];
          calage = "fichier";
          systeme = w.systeme;
        } else
          msg += w
            ? `Le fichier de géoréférencement pose l'image à ${frEsq(w.distanceKm, 0)} km du site (système non reconnu) : placement provisoire. `
            : "Fichier de géoréférencement illisible : placement provisoire. ";
      }
      if (!ancres) {
        // Au centre de la vue, sur 60 % de sa largeur.
        const b = map.getBounds();
        const largeurVue = Math.abs(versMerc(b.getEast(), centre.lat)[0] - versMerc(b.getWest(), centre.lat)[0]) * Math.cos((centre.lat * Math.PI) / 180);
        ancres = ancresProvisoires(p.largeur, p.hauteur, centre.lng, centre.lat, Math.min(2000, largeurVue * 0.6));
      }
      finirAjustement();
      if (calageEnCours()) finirCalage(true);
      esquisse = { nom: img.name.replace(/\.[^.]+$/, ""), image: p.image, largeur: p.largeur, hauteur: p.hauteur, papier: esquisse?.papier ?? false, ancres, calage, systeme };
      basculerCouche("esquisse", true);
      await afficherEsquisse();
      await sauverEsquisse();
      etatCouche("esquisse", msg.trim());
      if (calage === "provisoire") commencerCalage();
      else cadrerEsquisse();
    } catch {
      etatCouche("esquisse", "Image illisible par le navigateur.");
    }
  });

  // Calage par deux points.
  function texteEtape(): void {
    esqAideTexte.textContent =
      etape === "s1" ? "① Cliquez un repère sur l'esquisse (angle de bâtiment, carrefour…)"
      : etape === "c1" ? "① Cliquez sa position réelle sur la carte"
      : etape === "s2" ? "② Cliquez un second repère sur l'esquisse, loin du premier"
      : etape === "c2" ? "② Cliquez sa position réelle sur la carte"
      : "";
  }
  function marqueurCalage(texte: string, classe: string, p: [number, number]): maplibregl.Marker {
    const el = document.createElement("div");
    el.className = `at-esq-pt ${classe}`;
    el.textContent = texte;
    const mk = new maplibregl.Marker({ element: el }).setLngLat(p).addTo(map);
    mkCal.push(mk);
    return mk;
  }
  function commencerCalage(): void {
    if (!esquisse) return;
    if (trace !== "aucun" || profil || ptA) fermerCoupe();
    finirAjustement();
    finirPlacementMaquette();
    basculerCouche("esquisse", true);
    ancresAvantCalage = esquisse.ancres.map((a) => ({ ...a })) as [Ancre, Ancre];
    etape = "s1";
    calSrc = [];
    calDst = [];
    esqAide.hidden = false;
    texteEtape();
    map.getCanvas().style.cursor = "crosshair";
    btnEsq("caler").setAttribute("aria-pressed", "true");
  }
  function finirCalage(annule: boolean): void {
    if (annule && esquisse && ancresAvantCalage) {
      esquisse.ancres = ancresAvantCalage;
      majCoordonneesEsquisse();
    }
    etape = "aucun";
    calSrc = [];
    calDst = [];
    ancresAvantCalage = null;
    mkCal.splice(0).forEach((m) => m.remove());
    esqAide.hidden = true;
    map.getCanvas().style.cursor = "";
    btnEsq("caler").setAttribute("aria-pressed", "false");
  }
  function clicCalage(lon: number, lat: number): void {
    const e = esquisse;
    if (!e) return finirCalage(true);
    if (etape === "s1" || etape === "s2") {
      const [u, v] = carteVersPixel(similitude(e.ancres), lon, lat);
      if (u < 0 || v < 0 || u > e.largeur || v > e.hauteur) {
        esqAideTexte.textContent = "Ce point est hors de l'esquisse : cliquez sur l'image.";
        return;
      }
      if (etape === "s2" && Math.hypot(u - calSrc[0].u, v - calSrc[0].v) < Math.max(e.largeur, e.hauteur) * 0.05) {
        esqAideTexte.textContent = "② Trop près du premier repère : choisissez-en un plus éloigné sur l'esquisse.";
        return;
      }
      calSrc.push({ u, v });
      marqueurCalage(etape === "s1" ? "1" : "2", "source", [lon, lat]);
      etape = etape === "s1" ? "c1" : "c2";
    } else if (etape === "c1") {
      calDst.push([lon, lat]);
      // L'esquisse glisse aussitôt sur ce premier point : le second repère se trouve plus facilement.
      const s = versMerc(...mkCal[0].getLngLat().toArray() as [number, number]);
      const c = versMerc(lon, lat);
      e.ancres = translater(e.ancres, c[0] - s[0], c[1] - s[1]);
      majCoordonneesEsquisse();
      mkCal.splice(0).forEach((m) => m.remove());
      marqueurCalage("1", "cible", [lon, lat]);
      etape = "s2";
    } else if (etape === "c2") {
      const p1 = versMerc(...calDst[0]), p2 = versMerc(lon, lat);
      if (Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) < 1) {
        esqAideTexte.textContent = "② Trop près du premier point : cliquez la position réelle du second repère.";
        return;
      }
      e.ancres = [
        { ...calSrc[0], lon: calDst[0][0], lat: calDst[0][1] },
        { ...calSrc[1], lon, lat },
      ];
      e.calage = "points";
      e.systeme = undefined;
      majCoordonneesEsquisse();
      finirCalage(false);
      void sauverEsquisse();
      etatCouche("esquisse", "");
      return;
    }
    texteEtape();
  }
  btnEsq("caler").addEventListener("click", () => (calageEnCours() ? finirCalage(true) : commencerCalage()));

  // Ajustement : poignées ① et ② (rotation et échelle autour de l'autre), ✥ (déplacement).
  function finirAjustement(): void {
    if (!poignees.length) return;
    poignees.forEach((m) => m.remove());
    poignees = [];
    btnEsq("ajuster").setAttribute("aria-pressed", "false");
  }
  function commencerAjustement(): void {
    const e = esquisse;
    if (!e) return;
    if (calageEnCours()) finirCalage(true);
    basculerCouche("esquisse", true);
    const poignee = (texte: string, classe: string, p: [number, number]) => {
      const el = document.createElement("div");
      el.className = `at-esq-pt ${classe}`;
      el.textContent = texte;
      return new maplibregl.Marker({ element: el, draggable: true }).setLngLat(p).addTo(map);
    };
    const milieu = (): [number, number] => {
      const a = versMerc(e.ancres[0].lon, e.ancres[0].lat), b = versMerc(e.ancres[1].lon, e.ancres[1].lat);
      return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    };
    const centreLngLat = (): [number, number] => {
      const [x, y] = milieu();
      return [(x / 6378137) * (180 / Math.PI), (2 * Math.atan(Math.exp(y / 6378137)) - Math.PI / 2) * (180 / Math.PI)];
    };
    const m1 = poignee("1", "cible", [e.ancres[0].lon, e.ancres[0].lat]);
    const m2 = poignee("2", "cible", [e.ancres[1].lon, e.ancres[1].lat]);
    const mc = poignee("✥", "centre", centreLngLat());
    const tourner = (i: 0 | 1, m: maplibregl.Marker) => () => {
      const { lng, lat } = m.getLngLat();
      e.ancres[i] = { ...e.ancres[i], lon: lng, lat };
      if (e.calage === "provisoire" || e.calage === "fichier") e.calage = "points";
      majCoordonneesEsquisse();
      mc.setLngLat(centreLngLat());
    };
    m1.on("drag", tourner(0, m1));
    m2.on("drag", tourner(1, m2));
    let depart = milieu();
    mc.on("dragstart", () => (depart = milieu()));
    mc.on("drag", () => {
      const { lng, lat } = mc.getLngLat();
      const p = versMerc(lng, lat);
      e.ancres = translater(e.ancres, p[0] - depart[0], p[1] - depart[1]);
      depart = p;
      if (e.calage === "provisoire" || e.calage === "fichier") e.calage = "points";
      majCoordonneesEsquisse();
      m1.setLngLat([e.ancres[0].lon, e.ancres[0].lat]);
      m2.setLngLat([e.ancres[1].lon, e.ancres[1].lat]);
    });
    for (const m of [m1, m2, mc]) m.on("dragend", () => void sauverEsquisse());
    poignees = [m1, m2, mc];
    btnEsq("ajuster").setAttribute("aria-pressed", "true");
  }
  btnEsq("ajuster").addEventListener("click", () => (poignees.length ? finirAjustement() : commencerAjustement()));

  btnEsq("retirer").addEventListener("click", async () => {
    if (!esquisse || !confirm(`Retirer l'esquisse « ${esquisse.nom} » de l'atelier ? Votre fichier d'origine n'est pas touché.`)) return;
    finirAjustement();
    if (calageEnCours()) finirCalage(true);
    esquisse = null;
    papierCache = null;
    await effacerEsquisse();
    await afficherEsquisse();
    majPanneauEsquisse();
    etatCouche("esquisse", "");
    basculerCouche("esquisse", false);
  });
  esqPapier.addEventListener("change", async () => {
    if (!esquisse) return;
    esquisse.papier = esqPapier.checked;
    if (esquisse.papier) etatCouche("esquisse", "Traitement du papier…");
    await afficherEsquisse();
    etatCouche("esquisse", "");
    await sauverEsquisse();
  });
  // Esquisse gardée d'une session à l'autre : elle revient, affichée.
  void lireEsquisse().then(async (e) => {
    if (!e || esquisse) return;
    esquisse = e;
    majPanneauEsquisse();
    basculerCouche("esquisse", true);
    await afficherEsquisse();
  });

  // --- Maquette 3D importée (OBJ, GLB, glTF) ----------------------------------------------
  let maquette: { stockee: MaquetteStockee; lue: MaquetteLue } | null = null;
  let placementMaquette = false;
  let poigneeMaquette: maplibregl.Marker | null = null;
  const maqFichier = q<HTMLInputElement>("[data-maq-fichier]");
  const btnMaq = (a: string) => q<HTMLButtonElement>(`[data-maq-action="${a}"]`);
  const champMaq = <T extends HTMLElement>(n: string) => q<T>(`[data-maq="${n}"]`);

  function majPanneauMaquette(): void {
    const m = maquette;
    q<HTMLElement>("[data-maq-vide]").hidden = !!m;
    for (const sel of ["[data-maq-nom]", "[data-maq-info]", "[data-maq-reglages]"]) q<HTMLElement>(sel).hidden = !m;
    for (const a of ["placer", "deplacer", "retirer"]) btnMaq(a).hidden = !m;
    btnMaq("importer").textContent = m ? "Remplacer…" : "Importer une maquette…";
    if (!m) return;
    const r = m.stockee.reglages;
    const d = coucheMaquette.dimensions();
    q<HTMLElement>("[data-maq-nom]").textContent = `${m.stockee.nom} · ${m.stockee.format.toUpperCase()}`;
    const fr0 = (v: number) => v.toLocaleString("fr-FR", { maximumFractionDigits: v < 10 ? 1 : 0 });
    q<HTMLElement>("[data-maq-info]").textContent =
      (d ? `${fr0(d.l)} × ${fr0(d.p)} m au sol, ${fr0(d.h)} m de haut · ` : "") +
      `${m.lue.triangles.toLocaleString("fr-FR")} triangles` +
      (m.stockee.georef ? " · placée d'après ses coordonnées Lambert-93" : "") +
      (nbMasques ? ` · ${nbMasques} bâtiment${nbMasques > 1 ? "s" : ""} existant${nbMasques > 1 ? "s" : ""} masqué${nbMasques > 1 ? "s" : ""}` : "") +
      (d && (Math.max(d.l, d.p) > 3000 || Math.max(d.l, d.p, d.h) < 1) ? " · dimensions inhabituelles : vérifiez l'unité" : "");
    champMaq<HTMLSelectElement>("unite").value = String(r.unite);
    champMaq<HTMLSelectElement>("axe").value = r.axe;
    champMaq<HTMLInputElement>("rotation").value = String(Math.round(r.rotation * 10) / 10);
    champMaq<HTMLInputElement>("rotation-curseur").value = String(r.rotation);
    champMaq<HTMLInputElement>("decalage").value = String(r.decalage);
    champMaq<HTMLInputElement>("neutre").checked = r.neutre;
    champMaq<HTMLInputElement>("masquer").checked = r.masquer !== false;
    // Teinte du fichier sans objet pour l'OBJ (le .mtl n'est pas lu).
    champMaq<HTMLInputElement>("neutre").disabled = !m.lue.materiaux;
  }
  function majReglagesMaquette(sauver = true): void {
    if (!maquette) return;
    coucheMaquette.setReglages(maquette.stockee.reglages);
    poigneeMaquette?.setLngLat([maquette.stockee.reglages.lon, maquette.stockee.reglages.lat]);
    majPanneauMaquette();
    if (sauver) {
      void sauverMaquette();
      publierBati(); // emprise changée : bâti existant masqué à nouveau
    }
  }
  /** Bâtiments existants masqués par la maquette (affiché dans le panneau). */
  let nbMasques = 0;
  let maquetteVisible = false;
  /** Emprise de la maquette où le bâti existant disparaît ; null si rien à masquer. */
  function zoneMasquee(): { lat: number; lon: number }[] | null {
    if (!maquette || maquette.stockee.reglages.masquer === false || !etat.get("maquette")!.actif) return null;
    const e = coucheMaquette.empreinte();
    return e && e.length >= 3 ? e.map(([lon, lat]) => ({ lon, lat })) : null;
  }
  async function sauverMaquette(): Promise<void> {
    if (maquette && !(await ecrireMaquette(maquette.stockee)))
      etatCouche("maquette", "Ce navigateur ne garde pas la maquette (navigation privée ou espace plein) : elle sera perdue au rechargement.");
  }
  function cadrerMaquette(): void {
    if (!maquette) return;
    const d = coucheMaquette.dimensions();
    const r = maquette.stockee.reglages;
    const rayon = Math.max(60, d ? Math.hypot(d.l, d.p) : 100);
    const dLat = rayon / 111_320, dLon = dLat / Math.cos((r.lat * Math.PI) / 180);
    map.fitBounds([[r.lon - dLon, r.lat - dLat], [r.lon + dLon, r.lat + dLat]], { padding: 40, duration: 600, pitch: map.getPitch(), bearing: map.getBearing() });
  }

  btnMaq("importer").addEventListener("click", () => maqFichier.click());
  maqFichier.addEventListener("change", async () => {
    const f = maqFichier.files?.[0];
    maqFichier.value = "";
    if (!f) return;
    const format = formatDe(f.name);
    if (!format) {
      etatCouche(
        "maquette",
        /\.ifc$/i.test(f.name)
          ? "L'IFC n'est pas encore lu : exportez la maquette en GLB ou en OBJ."
          : /\.(skp|3dm|rvt|pln|dwg|fbx|dae|stl|3ds)$/i.test(f.name)
            ? "Ce format n'est pas lu : exportez la maquette en GLB (de préférence) ou en OBJ."
            : "Choisissez un fichier OBJ, GLB ou glTF.",
      );
      return;
    }
    etatCouche("maquette", "Lecture de la maquette…");
    try {
      const lue = await lireMaquette(f, format);
      const axe = axeProbable(lue, format);
      const unite = uniteProbable(lue, axe);
      const centre = map.getCenter();
      const pres = site ? { lon: site.lon, lat: site.lat } : { lon: centre.lng, lat: centre.lat };
      const geo = placementLambert93(lue, axe, unite, pres);
      const ancien = maquette?.stockee.reglages;
      const stockee: MaquetteStockee = {
        nom: f.name.replace(/\.[^.]+$/, ""),
        format,
        fichier: f,
        georef: geo ? "Lambert-93" : undefined,
        reglages: {
          lon: geo?.lon ?? pres.lon,
          lat: geo?.lat ?? pres.lat,
          rotation: geo?.rotation ?? 0,
          unite,
          axe,
          decalage: 0,
          neutre: ancien?.neutre ?? !lue.materiaux,
        },
      };
      if (!lue.materiaux) stockee.reglages.neutre = true;
      finirDeplacementMaquette();
      maquette = { stockee, lue };
      coucheMaquette.setMaquette(lue, stockee.reglages);
      basculerCouche("maquette", true);
      majPanneauMaquette();
      publierBati();
      await sauverMaquette();
      etatCouche(
        "maquette",
        (geo ? "Coordonnées Lambert-93 reconnues : maquette posée à sa place. " : "Maquette posée au centre du site : « Placer » pour choisir son point d'insertion. ") +
          (lue.triangles > 1_500_000 ? "Maquette lourde : l'affichage peut ralentir. " : ""),
      );
      cadrerMaquette();
    } catch (err) {
      const msg = String((err as Error)?.message ?? err);
      etatCouche(
        "maquette",
        /DRACO|meshopt|KHR_draco|EXT_meshopt/i.test(msg)
          ? "GLB compressé (Draco ou meshopt) : exportez-le sans compression."
          : format === "gltf"
            ? "glTF illisible : s'il est accompagné d'un .bin ou d'images, exportez plutôt un GLB (fichier unique)."
            : /Aucune surface/.test(msg)
              ? "Aucune surface dans ce fichier."
              : "Maquette illisible par le navigateur.",
      );
    }
  });

  // Placement au clic.
  function clicPlacementMaquette(lon: number, lat: number): void {
    if (maquette) {
      maquette.stockee.reglages.lon = lon;
      maquette.stockee.reglages.lat = lat;
      maquette.stockee.georef = undefined;
      majReglagesMaquette();
    }
    finirPlacementMaquette();
  }
  function finirPlacementMaquette(): void {
    if (!placementMaquette) return;
    placementMaquette = false;
    map.getCanvas().style.cursor = "";
    esqAide.hidden = true;
    btnMaq("placer").setAttribute("aria-pressed", "false");
  }
  btnMaq("placer").addEventListener("click", () => {
    if (placementMaquette) return finirPlacementMaquette();
    if (!maquette) return;
    if (trace !== "aucun" || profil || ptA) fermerCoupe();
    if (etape !== "aucun") finirCalage(true);
    finirDeplacementMaquette();
    basculerCouche("maquette", true);
    placementMaquette = true;
    esqAide.hidden = false;
    esqAideTexte.textContent = "Cliquez le point où poser le centre de la maquette";
    map.getCanvas().style.cursor = "crosshair";
    btnMaq("placer").setAttribute("aria-pressed", "true");
  });

  // Déplacement à la poignée.
  function finirDeplacementMaquette(): void {
    if (!poigneeMaquette) return;
    poigneeMaquette.remove();
    poigneeMaquette = null;
    btnMaq("deplacer").setAttribute("aria-pressed", "false");
  }
  btnMaq("deplacer").addEventListener("click", () => {
    if (poigneeMaquette) return finirDeplacementMaquette();
    if (!maquette) return;
    finirPlacementMaquette();
    basculerCouche("maquette", true);
    const el = document.createElement("div");
    el.className = "at-esq-pt centre";
    el.textContent = "✥";
    const r = maquette.stockee.reglages;
    poigneeMaquette = new maplibregl.Marker({ element: el, draggable: true }).setLngLat([r.lon, r.lat]).addTo(map);
    poigneeMaquette.on("drag", () => {
      if (!maquette || !poigneeMaquette) return;
      const { lng, lat } = poigneeMaquette.getLngLat();
      maquette.stockee.reglages.lon = lng;
      maquette.stockee.reglages.lat = lat;
      maquette.stockee.georef = undefined;
      coucheMaquette.setReglages(maquette.stockee.reglages);
    });
    poigneeMaquette.on("dragend", () => majReglagesMaquette());
    btnMaq("deplacer").setAttribute("aria-pressed", "true");
  });

  // Réglages.
  champMaq<HTMLSelectElement>("unite").addEventListener("change", (e) => {
    if (!maquette) return;
    maquette.stockee.reglages.unite = Number((e.target as HTMLSelectElement).value);
    majReglagesMaquette();
  });
  champMaq<HTMLSelectElement>("axe").addEventListener("change", (e) => {
    if (!maquette) return;
    maquette.stockee.reglages.axe = (e.target as HTMLSelectElement).value as "y" | "z";
    majReglagesMaquette();
  });
  const rotation = (v: number, sauver: boolean) => {
    if (!maquette || !Number.isFinite(v)) return;
    maquette.stockee.reglages.rotation = ((((v + 180) % 360) + 360) % 360) - 180;
    maquette.stockee.georef = undefined;
    majReglagesMaquette(sauver);
  };
  champMaq<HTMLInputElement>("rotation-curseur").addEventListener("input", (e) => rotation(Number((e.target as HTMLInputElement).value), false));
  champMaq<HTMLInputElement>("rotation-curseur").addEventListener("change", (e) => rotation(Number((e.target as HTMLInputElement).value), true));
  champMaq<HTMLInputElement>("rotation").addEventListener("change", (e) => rotation(Number((e.target as HTMLInputElement).value.replace(",", ".")), true));
  champMaq<HTMLInputElement>("decalage").addEventListener("change", (e) => {
    if (!maquette) return;
    const v = Number((e.target as HTMLInputElement).value.replace(",", "."));
    if (!Number.isFinite(v)) return;
    maquette.stockee.reglages.decalage = v;
    majReglagesMaquette();
  });
  champMaq<HTMLInputElement>("masquer").addEventListener("change", (e) => {
    if (!maquette) return;
    maquette.stockee.reglages.masquer = (e.target as HTMLInputElement).checked;
    majReglagesMaquette();
  });
  champMaq<HTMLInputElement>("neutre").addEventListener("change", (e) => {
    if (!maquette) return;
    maquette.stockee.reglages.neutre = (e.target as HTMLInputElement).checked;
    majReglagesMaquette();
  });
  btnMaq("retirer").addEventListener("click", async () => {
    if (!maquette || !confirm(`Retirer la maquette « ${maquette.stockee.nom} » de l'atelier ? Votre fichier d'origine n'est pas touché.`)) return;
    finirPlacementMaquette();
    finirDeplacementMaquette();
    maquette = null;
    coucheMaquette.setMaquette(null, null);
    await effacerMaquette();
    publierBati();
    majPanneauMaquette();
    etatCouche("maquette", "");
    basculerCouche("maquette", false);
  });
  // Maquette gardée d'une session à l'autre.
  void lireMaquetteStockee().then(async (s) => {
    if (!s || maquette) return;
    try {
      const lue = await lireMaquette(s.fichier, s.format);
      await pret;
      if (maquette) return;
      maquette = { stockee: s, lue };
      coucheMaquette.setMaquette(lue, s.reglages);
      majPanneauMaquette();
      basculerCouche("maquette", true);
      publierBati();
    } catch {
      etatCouche("maquette", "La maquette gardée n'a pas pu être relue : importez-la de nouveau.");
    }
  });

  // --- Commerces et services en rez-de-chaussée --------------------------------------------
  /** Parcelles du site : l'espace public est ce qu'elles ne couvrent pas (façades sur rue, points dans la rue). */
  let parcellesLineaire: { pour: SiteContext; liste: { lon: number; lat: number }[][] } | null = null;
  let parcellesEnCours: Promise<void> | null = null;
  function parcellesDuSite(ctx: SiteContext): Promise<void> {
    if (parcellesLineaire?.pour === ctx) return Promise.resolve();
    parcellesEnCours ??= chargerParcelles(ctx.lat, ctx.lon, ctx.radiusM ?? 300)
      .then((liste) => void (parcellesLineaire = { pour: ctx, liste }))
      .catch(() => void (parcellesLineaire = { pour: ctx, liste: [] })) // sans cadastre : mur extérieur le plus proche
      .finally(() => (parcellesEnCours = null));
    return parcellesEnCours;
  }
  let commercesPour: SiteContext | null = null;
  /** Pré-inventaire du site (sources), sans le relevé. */
  let commercesBase: Commerce[] = [];
  /** Ce qui est affiché : pré-inventaire + ajouts, corrigés par le relevé, numérotés. */
  let commercesAffiches: (Commerce & { statut: StatutCommerce; num: number; note?: string })[] = [];
  let releve = lireReleve();
  let etiquettesCommerces: "noms" | "numeros" | "aucune" = "noms";
  try {
    const v = localStorage.getItem("atelier:commerces-etiquettes");
    if (v === "noms" || v === "numeros" || v === "aucune") etiquettesCommerces = v;
  } catch {
    /* rien */
  }
  let ajoutCommerce = false;
  let popupCommerce: maplibregl.Popup | null = null;

  /** Pictogrammes : pastille de la famille ; vacant en blanc cerclé de gris ; autre ou fermé en gris. */
  /** Pictogramme d'une famille : pastille de couleur et emoji ; vacant en blanc cerclé de gris ; autre ou fermé en gris. */
  function pictoCommerce(f: (typeof FAMILLES_COMMERCE)[number], v: "a" | "c" | "v" | "x", px: number): HTMLCanvasElement {
    const R = 13, T = (R + 3) * 2;
    const cv = document.createElement("canvas");
    cv.width = cv.height = T * px;
    const g = cv.getContext("2d")!;
    g.scale(px, px);
    const c = T / 2;
    g.beginPath();
    g.arc(c, c, R, 0, Math.PI * 2);
    g.fillStyle = v === "v" ? "#ffffff" : v === "x" ? "#8e8e93" : f.couleur;
    g.fill();
    g.lineWidth = v === "c" ? 2.6 : 1.6;
    g.strokeStyle = v === "v" ? "#8e8e93" : "#ffffff";
    if (v === "v") g.setLineDash([3, 2]);
    g.stroke();
    if (v === "c") {
      g.setLineDash([]);
      g.beginPath();
      g.arc(c, c, R + 2, 0, Math.PI * 2);
      g.lineWidth = 1;
      g.strokeStyle = "#1d1d1f";
      g.stroke();
    }
    g.font = `${v === "v" ? "bold 12px" : "13px"} -apple-system, "Segoe UI Emoji", "Apple Color Emoji", sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillStyle = v === "v" ? "#8e8e93" : "#ffffff";
    g.fillText(v === "v" ? "V" : f.picto, c, c + 0.5);
    return cv;
  }
  function iconesCommerces(): void {
    const px = 2;
    for (const f of FAMILLES_COMMERCE)
      for (const v of ["a", "c", "v", "x"] as const) {
        const nom = `com-${f.id}-${v}`;
        if (map.hasImage(nom)) continue;
        const cv = pictoCommerce(f, v, px);
        map.addImage(nom, cv.getContext("2d")!.getImageData(0, 0, cv.width, cv.height), { pixelRatio: px });
      }
  }

  function variante(s: StatutCommerce): "a" | "c" | "v" | "x" {
    return s === "confirme" ? "c" : s === "vacant" ? "v" : s === "autre" || s === "ferme" ? "x" : "a";
  }

  /** Recompose l'affichage (relevé appliqué, numéros par famille puis d'ouest en est). */
  function majCommerces(): void {
    const ordre = new Map(FAMILLES_COMMERCE.map((f, k) => [f.id, k]));
    const tous = [...commercesBase, ...releve.ajouts.filter((a) => !site || dansRayon(a))].map((c) => ({ ...appliquerReleve(c, releve.releves[c.id]), note: releve.releves[c.id]?.note }));
    tous.sort((a, b) => ordre.get(a.famille)! - ordre.get(b.famille)! || a.lon - b.lon);
    commercesAffiches = tous.map((c, k) => ({ ...c, num: k + 1 }));
    const src = map.getSource("commerces") as maplibregl.GeoJSONSource | undefined;
    src?.setData({
      type: "FeatureCollection",
      features: commercesAffiches.map((c) => ({
        type: "Feature",
        properties: {
          id: c.id,
          num: c.num,
          nom: etiquettesCommerces === "numeros" ? String(c.num) : c.nom || c.activite,
          icone: `com-${c.famille}-${variante(c.statut)}`,
          couleur: c.statut === "vacant" || c.statut === "ferme" || c.statut === "autre" ? "#8e8e93" : FAMILLE[c.famille].couleur,
        },
        geometry: { type: "Point", coordinates: [c.lon, c.lat] },
      })),
    });
    majPanneauCommerces();
    majLineaire();
  }
  function dansRayon(c: { lat: number; lon: number }): boolean {
    if (!site) return true;
    const k = Math.PI / 180;
    const d = Math.hypot((c.lon - site.lon) * k * Math.cos(site.lat * k), (c.lat - site.lat) * k) * 6_371_000;
    return d <= (site.radiusM ?? 300) * 1.05;
  }

  /** Synthèse par famille (activités, hors vacants, fermés et autres activités), vacance et relevé. */
  function syntheseCommerces() {
    const actifs = commercesAffiches.filter((c) => c.statut !== "vacant" && c.statut !== "ferme" && c.statut !== "autre");
    const vacants = commercesAffiches.filter((c) => c.statut === "vacant").length;
    const familles = FAMILLES_COMMERCE.map((f) => {
      const n = actifs.filter((c) => c.famille === f.id).length;
      return { famille: f, n, pct: Math.round((n / Math.max(1, actifs.length)) * 100) };
    }).filter((x) => x.n);
    return {
      familles,
      actifs: actifs.length,
      vacants,
      tauxVacance: actifs.length + vacants ? Math.round((vacants / (actifs.length + vacants)) * 100) : 0,
      verifies: commercesAffiches.filter((c) => c.statut !== "averifier").length,
      total: commercesAffiches.length,
    };
  }
  function majPanneauCommerces(): void {
    const actifs = commercesAffiches.filter((c) => c.statut !== "vacant" && c.statut !== "ferme" && c.statut !== "autre");
    const vacants = commercesAffiches.filter((c) => c.statut === "vacant").length;
    const verifies = commercesAffiches.filter((c) => c.statut !== "averifier").length;
    const lignes = FAMILLES_COMMERCE.map((f) => {
      const n = actifs.filter((c) => c.famille === f.id).length;
      if (!n) return "";
      const pct = Math.round((n / Math.max(1, actifs.length)) * 100);
      return `<tr><td><span class="at-com-pastille" style="background:${f.couleur}"></span>${esc(f.libelle)}</td><td>${n}</td><td>${pct} %</td></tr>`;
    }).join("");
    const st = q<HTMLElement>("[data-com-stats]");
    st.innerHTML = commercesAffiches.length
      ? `<table class="at-com-table"><tbody>${lignes}</tbody><tfoot><tr><td>Activités</td><td>${actifs.length}</td><td></td></tr>${
          vacants ? `<tr><td>Locaux vacants</td><td>${vacants}</td><td>${Math.round((vacants / (actifs.length + vacants)) * 100)} %</td></tr>` : ""
        }</tfoot></table>
        <p class="at-note">Relevé : ${verifies} / ${commercesAffiches.length} points vérifiés sur le terrain${
          verifies < commercesAffiches.length ? " ; la vacance n'est connue qu'après le relevé" : ""
        }.</p>`
      : "";
    const liste = q<HTMLDetailsElement>("[data-com-liste]");
    liste.hidden = !commercesAffiches.length;
    liste.querySelector("ol")!.innerHTML = commercesAffiches
      .map((c) => `<li value="${c.num}"><span class="at-com-pastille" style="background:${c.statut === "vacant" || c.statut === "ferme" ? "#9a9a9e" : FAMILLE[c.famille].couleur}"></span>${esc(c.nom || "Sans nom")} <span class="at-note">${esc(c.statut === "vacant" ? "vacant" : c.activite)}</span></li>`)
      .join("");
  }

  async function dessinerCommerces(): Promise<void> {
    if (!site || !(etat.get("commerces")!.actif || etat.get("lineaire")!.actif) || commercesPour === site) return;
    const ctx = site;
    commercesPour = ctx;
    await pret;
    iconesCommerces();
    etatCouche("commerces", "Lecture de Sirene et d'OpenStreetMap…");
    try {
      const inv = await chargerCommerces(ctx.lat, ctx.lon, ctx.radiusM ?? 300, (t) => site === ctx && etatCouche("commerces", t));
      if (site !== ctx) return;
      // Points tombés dans la rue (terrasse, adresse) : ramenés devant leur façade.
      etatCouche("commerces", "Recalage sur le cadastre…");
      await parcellesDuSite(ctx);
      if (site !== ctx) return;
      const recales = recalerDansParcelles(inv.commerces, parcellesLineaire?.liste ?? [], ctx.lat);
      commercesBase = inv.commerces;
      majCommerces();
      const deux = inv.commerces.filter((c) => c.sources.length > 1).length;
      etatCouche(
        "commerces",
        `${inv.commerces.length} points : ${deux} trouvés dans les deux sources, ${inv.commerces.filter((c) => c.sources[0] === "sirene" && c.sources.length === 1).length} dans Sirene seul, ${inv.commerces.filter((c) => c.sources[0] === "osm" && c.sources.length === 1).length} dans OpenStreetMap seul.` +
          (recales ? ` ${recales} point${recales > 1 ? "s" : ""} tombé${recales > 1 ? "s" : ""} sur l'espace public ramené${recales > 1 ? "s" : ""} devant la façade.` : "") +
          (inv.erreurs.length ? ` ${inv.erreurs.join(" et ")} n'a pas répondu : inventaire partiel.` : ""),
      );
    } catch {
      commercesPour = null;
      if (site === ctx) etatCouche("commerces", "Ni Sirene ni OpenStreetMap n'ont répondu. Réessayer en réactivant la couche.");
    }
  }

  function enregistrerReleve(id: string, maj: Partial<Releve>): void {
    const avant = releve.releves[id];
    const actuel = commercesAffiches.find((x) => x.id === id)?.statut ?? "averifier";
    releve.releves[id] = { ...avant, ...maj, statut: maj.statut ?? avant?.statut ?? actuel, date: new Date().toISOString().slice(0, 10) };
    if (!ecrireReleve(releve)) etatCouche("commerces", "Ce navigateur ne garde pas le relevé (navigation privée ou espace plein) : exportez-le avant de fermer.");
    majCommerces();
  }

  function ouvrirFicheCommerce(id: string, lngLat: maplibregl.LngLatLike): void {
    const c = commercesAffiches.find((x) => x.id === id);
    if (!c) return;
    popupCommerce?.remove();
    const sources = c.sources.map((s) => (s === "sirene" ? "Sirene" : s === "osm" ? "OpenStreetMap" : "relevé")).join(" + ");
    const html = `<div class="at-com-fiche">
      <input type="text" data-f="nom" value="${esc(c.nom)}" placeholder="Nom de l'enseigne" aria-label="Nom">
      <p class="at-note">${esc(c.activite)}${c.adresse ? ` · ${esc(c.adresse)}` : ""}<br>${esc(sources)}${c.siret ? ` · <a href="https://annuaire-entreprises.data.gouv.fr/etablissement/${c.siret}" target="_blank" rel="noopener">fiche ↗</a>` : ""}${c.douteux ? "<br>Entrepreneur sans enseigne à son siège : activité peut-être à domicile." : ""}${c.membres ? `<br>${c.membres.map(esc).join("<br>")}` : ""}</p>
      <select data-f="famille" aria-label="Famille">${FAMILLES_COMMERCE.map((f) => `<option value="${f.id}"${f.id === c.famille ? " selected" : ""}>${esc(f.libelle)}</option>`).join("")}</select>
      <div class="at-com-statuts">${STATUTS.map((s) => `<button type="button" data-statut="${s.id}" aria-pressed="${s.id === c.statut}">${esc(s.libelle)}</button>`).join("")}</div>
      <input type="text" data-f="note" value="${esc(c.note ?? "")}" placeholder="Note de terrain" aria-label="Note">
      ${c.sources.includes("terrain") ? `<button type="button" class="at-bouton" data-supprimer>Supprimer cet ajout</button>` : ""}
    </div>`;
    popupCommerce = new maplibregl.Popup({ maxWidth: "280px", closeOnClick: true }).setLngLat(lngLat).setHTML(html).addTo(map);
    const el = popupCommerce.getElement();
    el.querySelectorAll<HTMLButtonElement>("[data-statut]").forEach((b) =>
      b.addEventListener("click", () => {
        enregistrerReleve(id, { statut: b.dataset.statut as StatutCommerce });
        el.querySelectorAll("[data-statut]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      }),
    );
    el.querySelector<HTMLInputElement>('[data-f="nom"]')!.addEventListener("change", (e) => enregistrerReleve(id, { nom: (e.target as HTMLInputElement).value.trim() || undefined }));
    el.querySelector<HTMLInputElement>('[data-f="note"]')!.addEventListener("change", (e) => enregistrerReleve(id, { note: (e.target as HTMLInputElement).value.trim() || undefined }));
    el.querySelector<HTMLSelectElement>('[data-f="famille"]')!.addEventListener("change", (e) => enregistrerReleve(id, { famille: (e.target as HTMLSelectElement).value as FamilleCommerce }));
    el.querySelector<HTMLButtonElement>("[data-supprimer]")?.addEventListener("click", () => {
      releve.ajouts = releve.ajouts.filter((a) => a.id !== id);
      delete releve.releves[id];
      ecrireReleve(releve);
      popupCommerce?.remove();
      majCommerces();
    });
  }
  map.on("click", "commerces-icones", (ev) => {
    if (choixParcelles || calageEnCours() || trace !== "aucun" || ev.originalEvent === evtCoupe) return;
    const id = ev.features?.[0]?.properties?.id as string | undefined;
    if (!id) return;
    evtCoupe = ev.originalEvent; // pas d'autre fiche pour ce clic
    ouvrirFicheCommerce(id, ev.lngLat);
  });
  map.on("mouseenter", "commerces-icones", () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", "commerces-icones", () => (map.getCanvas().style.cursor = calageEnCours() ? "crosshair" : ""));

  // Ajout d'un commerce absent des bases.
  function finirAjoutCommerce(): void {
    if (!ajoutCommerce) return;
    ajoutCommerce = false;
    map.getCanvas().style.cursor = "";
    esqAide.hidden = true;
    q<HTMLButtonElement>('[data-com-action="ajouter"]').setAttribute("aria-pressed", "false");
  }
  function clicAjoutCommerce(lon: number, lat: number): void {
    finirAjoutCommerce();
    const c: Commerce = { id: `ajout:${Date.now().toString(36)}`, nom: "", famille: "services", activite: "Ajouté sur le terrain", adresse: "", lon, lat, sources: ["terrain"] };
    releve.ajouts.push(c);
    releve.releves[c.id] = { statut: "confirme", date: new Date().toISOString().slice(0, 10) };
    ecrireReleve(releve);
    majCommerces();
    ouvrirFicheCommerce(c.id, [lon, lat]);
  }
  q<HTMLButtonElement>('[data-com-action="ajouter"]').addEventListener("click", () => {
    if (ajoutCommerce) return finirAjoutCommerce();
    if (etape !== "aucun") finirCalage(true);
    finirPlacementMaquette();
    basculerCouche("commerces", true);
    ajoutCommerce = true;
    esqAide.hidden = false;
    esqAideTexte.textContent = "Cliquez l'emplacement du commerce à ajouter";
    map.getCanvas().style.cursor = "crosshair";
    q<HTMLButtonElement>('[data-com-action="ajouter"]').setAttribute("aria-pressed", "true");
  });

  // Étiquettes : noms, numéros (avec la liste numérotée) ou rien.
  root.querySelectorAll<HTMLButtonElement>("[data-com-etiq]").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.comEtiq === etiquettesCommerces));
    b.addEventListener("click", () => {
      etiquettesCommerces = b.dataset.comEtiq as typeof etiquettesCommerces;
      try {
        localStorage.setItem("atelier:commerces-etiquettes", etiquettesCommerces);
      } catch {
        /* rien */
      }
      root.querySelectorAll("[data-com-etiq]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      styleEtiquettesCommerces();
      majCommerces();
      appliquer("commerces");
    });
  });
  /** Numéros : dans une pastille de la couleur de la famille (comme l'index), toujours affichés ; noms : à côté du pictogramme. */
  function styleEtiquettesCommerces(): void {
    const num = etiquettesCommerces === "numeros";
    const L = "commerces-etiquettes";
    map.setLayoutProperty(L, "text-font", [num ? "Source Sans Pro Bold" : "Source Sans Pro Regular"]);
    map.setLayoutProperty(L, "text-size", num ? ["interpolate", ["linear"], ["zoom"], 14, 7.5, 16, 10, 18, 13, 20, 15] : 11);
    map.setLayoutProperty(L, "text-variable-anchor", num ? ["center"] : ["left", "right", "top", "bottom"]);
    map.setLayoutProperty(L, "text-radial-offset", num ? 0 : 1.4);
    map.setLayoutProperty(L, "text-allow-overlap", num);
    map.setLayoutProperty(L, "text-ignore-placement", num);
    map.setPaintProperty(L, "text-color", num ? "#ffffff" : "#1d1d1f");
    map.setPaintProperty(L, "text-halo-width", num ? 0 : 1.4);
    map.setLayerZoomRange(L, num ? 0 : 15.5, 24);
  }
  void pret.then(styleEtiquettesCommerces);

  // Exports du relevé.
  const exportCommerces = (format: "csv" | "geojson") => {
    if (!commercesAffiches.length) return;
    const nom = `commerces-rdc-${today()}`;
    if (format === "csv") telecharger(new Blob([versCsv(commercesAffiches)], { type: "text/csv;charset=utf-8" }), `${nom}.csv`);
    else
      telecharger(
        new Blob(
          [
            JSON.stringify({
              type: "FeatureCollection",
              features: commercesAffiches.map((c) => ({
                type: "Feature",
                properties: { num: c.num, id: c.id, nom: c.nom, famille: FAMILLE[c.famille].libelle, activite: c.activite, adresse: c.adresse, statut: STATUTS.find((s) => s.id === c.statut)?.libelle, sources: c.sources.join("+"), siret: c.siret ?? null, note: c.note ?? null },
                geometry: { type: "Point", coordinates: [c.lon, c.lat] },
              })),
            }),
          ],
          { type: "application/geo+json" },
        ),
        `${nom}.geojson`,
      );
  };
  q<HTMLButtonElement>('[data-com-action="csv"]').addEventListener("click", () => exportCommerces("csv"));
  q<HTMLButtonElement>('[data-com-action="geojson"]').addEventListener("click", () => exportCommerces("geojson"));
  q<HTMLButtonElement>('[data-com-action="synthese"]').addEventListener("click", () => {
    if (!commercesAffiches.length) return;
    const sy = syntheseCommerces();
    const l = [
      `Commerces et services en rez-de-chaussée — ${site?.label ?? ""} — rayon ${site?.radiusM ?? ""} m — ${today()}`,
      "Famille;Nombre;Part des activités (%)",
      ...sy.familles.map((x) => `${x.famille.libelle};${x.n};${x.pct}`),
      `Activités;${sy.actifs};100`,
      `Locaux vacants;${sy.vacants};${sy.tauxVacance} (des locaux commerciaux)`,
      `Relevé de terrain;${sy.verifies} / ${sy.total} points vérifiés;`,
      "Sources : Sirene (INSEE, API Recherche d'entreprises) × OpenStreetMap ; relevé de terrain",
    ];
    telecharger(new Blob(["\ufeff" + l.join("\n")], { type: "text/csv;charset=utf-8" }), `commerces-synthese-${today()}.csv`);
  });

  // Linéaire actif : façades occupées, à partir des commerces (relevé compris) et du bâti BD TOPO.
  async function dessinerLineaire(): Promise<void> {
    if (!site || !etat.get("lineaire")!.actif) return;
    const ctx = site;
    if (parcellesLineaire?.pour !== ctx) {
      etatCouche("lineaire", "Lecture du cadastre (espace public)…");
      await parcellesDuSite(ctx);
      if (site !== ctx) return;
    }
    if (!batiComplet || batiComplet.ctx !== site) {
      etatCouche("lineaire", "Chargement des bâtiments…");
      await chargerCouche("bati");
    }
    if (commercesPour !== site) await dessinerCommerces();
    majLineaire();
  }
  function majLineaire(): void {
    if (!site || !etat.get("lineaire")!.actif || !dernierBatiData || !commercesAffiches.length) return;
    const parcelles = parcellesLineaire?.pour === site ? parcellesLineaire.liste : [];
    const r = lineaireActif(commercesAffiches, dernierBatiData.buildings.map((b) => b.polygon), site.lat, parcelles);
    (map.getSource("lineaire") as maplibregl.GeoJSONSource | undefined)?.setData(r.geojson);
    const fr0 = (v: number) => Math.round(v).toLocaleString("fr-FR");
    etatCouche(
      "lineaire",
      `Façades actives : ${fr0(r.actifM)} m` +
        (r.vacantM ? ` · vacantes : ${fr0(r.vacantM)} m (${Math.round((r.vacantM / (r.actifM + r.vacantM)) * 100)} % du linéaire commercial)` : "") +
        (commercesAffiches.some((c) => c.statut === "averifier") ? ". Points non encore vérifiés compris." : ".") +
        (parcelles.length ? "" : " Cadastre indisponible : façade la plus proche, sur rue ou sur cour."),
    );
  }

  // --- Vue maquette ------------------------------------------------------------------------
  q<HTMLButtonElement>(".at-maquette-btn").addEventListener("click", async () => {
    if (!site) return;
    const ctx = site;
    const btn = q<HTMLButtonElement>(".at-maquette-btn");
    btn.disabled = true;
    try {
      // La maquette suit les calques de l'atelier : bâti et arbres seulement s'ils sont affichés.
      const avecBati = etat.get("bati")!.actif;
      if (avecBati && (!batiComplet || batiComplet.ctx !== ctx)) await chargerCouche("bati");
      const { ouvrirVueMaquette } = await import("./vue-maquette");
      await ouvrirVueMaquette({
        map,
        lat: ctx.lat,
        lon: ctx.lon,
        rayonM: ctx.radiusM ?? 300,
        label: ctx.label,
        source: sourceAlt,
        batiments: (avecBati ? dernierBatiData?.buildings ?? [] : []).map((b) => ({ ring: b.polygon.map((p) => [p.lon, p.lat] as [number, number]), h: b.heightM ?? DEFAULT_HEIGHT_M })),
        arbres: etat.get("arbres")!.actif && derniersArbres ? derniersArbres.arbres : [],
        soleil: dernierSoleil,
      });
    } finally {
      btn.disabled = false;
    }
  });

  // --- Données dépendant du site ---------------------------------------------------
  const charge = new Set<string>();
  function etatCouche(id: string, texte: string): void {
    const p = root.querySelector<HTMLElement>(`[data-couche="${id}"] .at-etat`);
    if (!p) return;
    p.hidden = !texte;
    p.textContent = texte;
  }

  /** Bâtiments chargés pour le site, avant tout masquage par la maquette. */
  type BatiSite = { data: BuildingsResult; ctx: SiteContext };
  let batiComplet: BatiSite | null = null;
  let batiPublie: { source: BatiSite; cle: string } | null = null;
  /**
   * Diffuse les bâtiments à toutes les couches qui en dépendent (2D, extrusions,
   * arêtes, volumes LiDAR, ombres, heures de soleil, coupe), sans ceux que la
   * maquette importée remplace.
   */
  function publierBati(): void {
    if (!batiComplet || site !== batiComplet.ctx) return;
    const { ctx } = batiComplet;
    const zone = zoneMasquee();
    const masques = zone ? batiComplet.data.buildings.map((b, k) => (sousMaquette(b.polygon, zone) ? k : -1)).filter((k) => k >= 0) : [];
    // Rien n'a changé depuis la dernière diffusion : on évite de tout recalculer (volumes LiDAR, ombres).
    const cle = masques.join(",");
    if (batiPublie?.source === batiComplet && batiPublie.cle === cle) return;
    batiPublie = { source: batiComplet, cle };
    const exclus = new Set(masques);
    const data: BuildingsResult = masques.length ? { ...batiComplet.data, buildings: batiComplet.data.buildings.filter((_, k) => !exclus.has(k)) } : batiComplet.data;
    nbMasques = masques.length;
    dernierBati = batiGeoJSON(data);
    dernierBatiData = data;
    if (etat.get("bati")!.actif && mode3d && batiRendu !== "extrude") void chargerBatiLidar();
    (map.getSource("bati") as maplibregl.GeoJSONSource).setData(dernierBati);
    coucheContours3D.setBatiments(
      data.buildings.map((b) => ({ ring: b.polygon.map((p) => [p.lon, p.lat] as [number, number]), h: b.heightM ?? DEFAULT_HEIGHT_M })),
      ctx.lat,
      ctx.lon,
    );
    if (profil) void tracerCoupe();
    const sb: ShadowBuilding[] = data.buildings.map((b) => ({ ring: b.polygon.map((p) => [p.lon, p.lat] as [number, number]), heightM: b.heightM }));
    worker.postMessage({ kind: "buildings", buildings: sb, lat0: ctx.lat, lon0: ctx.lon } satisfies ShadowRequest);
    workerCumul.postMessage({ kind: "buildings", buildings: sb, lat0: ctx.lat, lon0: ctx.lon } satisfies ShadowRequest);
    batimentsEnvoyes = true;
    demanderOmbres();
    demanderCumul();
    majPanneauMaquette();
    majLineaire();
  }
  /** Un bâtiment est sous la maquette si son centre (moyenne des sommets) est dans l'emprise. */
  function sousMaquette(poly: { lat: number; lon: number }[], zone: { lat: number; lon: number }[]): boolean {
    if (!poly.length) return false;
    const c = poly.reduce((a, p) => ({ lat: a.lat + p.lat / poly.length, lon: a.lon + p.lon / poly.length }), { lat: 0, lon: 0 });
    return pointInPolygon(c, zone);
  }
  async function chargerCouche(id: string): Promise<void> {
    if (!site || charge.has(id)) return;
    const ctx = site;
    const r = ctx.radiusM ?? 150;
    charge.add(id);
    try {
      if (id === "bati") {
        etatCouche(id, "Chargement…");
        const data = await fetchBuildingsWithHeight(ctx, r);
        if (site !== ctx) return;
        batiComplet = { data, ctx };
        publierBati();
        const connues = data.buildings.filter((b) => b.heightM !== null).length;
        q<HTMLElement>("[data-bati-source]").textContent =
          data.source === "indisponible"
            ? "Bâtiments indisponibles (BD TOPO et OpenStreetMap n'ont pas répondu)."
            : `${data.buildings.length} bâtiments · ${BUILDING_SOURCE_LABEL[data.source]} · hauteur connue pour ${
                data.buildings.length ? Math.round((connues / data.buildings.length) * 100) : 0
              } %`;
        etatCouche(id, "");
        if (data.source === "indisponible") charge.delete(id);
      } else if (id === "ombres") {
        await chargerCouche("bati");
        demanderOmbres();
      } else if (id === "arbres") {
        etatCouche(id, sourceArbres === "lidar" ? "Détection des arbres dans le LiDAR HD…" : "Chargement…");
        let arbres: ArbreOsm[];
        let texte: string;
        const fr = (v: number) => v.toLocaleString("fr-FR", { maximumFractionDigits: 1 });
        if (sourceArbres === "lidar") {
          try {
            const c = await canopeePour(ctx);
            if (!c.arbresDetectes) throw new Error("cercle trop grand");
            arbres = c.arbres;
            texte = `${arbres.length} arbres détectés dans le LiDAR HD (${fr(c.densiteHa)} / ha), hauteur et houppier mesurés.` + (c.couverturePct < 95 ? ` LiDAR ou CoSIA sur ${fr(c.couverturePct)} % du cercle seulement.` : "");
          } catch {
            arbres = await fetchTrees(ctx, r);
            texte = `Arbres LiDAR non détectés (LiDAR HD pas encore publié, service muet, ou cercle de plus de 1,1 km : canopée seule) : ${arbres.length} arbres OpenStreetMap.`;
          }
        } else {
          arbres = await fetchTrees(ctx, r);
          texte = arbres.length ? `${arbres.length} arbres recensés dans OpenStreetMap.` : "Aucun arbre recensé dans OpenStreetMap ici (inventaire souvent incomplet).";
        }
        if (site !== ctx) return;
        (map.getSource("arbres") as maplibregl.GeoJSONSource).setData({
          type: "FeatureCollection",
          features: arbres.map((a) => ({ type: "Feature", properties: { resineux: !!a.resineux }, geometry: { type: "Point", coordinates: [a.lon, a.lat] } })),
        });
        arbresBruts = { arbres, lat0: ctx.lat, lon0: ctx.lon };
        poserArbres();
        if (arbres.length > MAX_ARBRES)
          texte += ` Volumes 3D limités aux ${MAX_ARBRES.toLocaleString("fr-FR")} arbres les plus proches du centre (ombres et canopée : tous les arbres).`;
        etatCouche(id, texte);
        if (rendu === "canopee") void chargerCanopee3D();
      } else if (id === "canopee") {
        etatCouche(id, "Lecture du LiDAR HD et de CoSIA…");
        const c = await canopeePour(ctx);
        if (site !== ctx) return;
        const toile = document.createElement("canvas");
        toile.width = c.image.largeur;
        toile.height = c.image.hauteur;
        toile.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(c.image.rgba), c.image.largeur, c.image.hauteur), 0, 0);
        const [o, su, e, n] = c.image.emprise;
        const coords: [[number, number], [number, number], [number, number], [number, number]] = [[o, n], [e, n], [e, su], [o, su]];
        const url = toile.toDataURL("image/png");
        const src = map.getSource("canopee") as maplibregl.ImageSource | undefined;
        if (src) src.updateImage({ url, coordinates: coords });
        else {
          map.addSource("canopee", { type: "image", url, coordinates: coords });
          // Rééchantillonnage par défaut (linéaire) : en « nearest », MapLibre noircit
          // toute la carte drapée quand le relief est actif (constaté le 04/12/2026).
          map.addLayer({ id: "canopee", type: "raster", source: "canopee", paint: { "raster-opacity": etat.get("canopee")!.opacite } }, "arbres");
        }
        appliquer("canopee");
        const fr = (v: number) => v.toLocaleString("fr-FR", { maximumFractionDigits: 1 });
        etatCouche(
          id,
          `Canopée ${fr(c.canopeePct)} % du cercle de ${c.rayonM} m · hauteur moyenne ${fr(c.hMoy)} m, 90 % sous ${fr(c.hP90)} m · ` +
            (c.arbresDetectes ? `${c.arbres.length} arbres détectés. ` : "cercle trop grand pour détecter les arbres un à un. ") + `LiDAR HD × CoSIA ${c.millesimeCosia}, pixels de ${fr(c.pixelM)} m` +
            (c.couverturePct < 95 ? ` ; données sur ${fr(c.couverturePct)} % du cercle.` : "."),
        );
      } else if (id === "vegetation") {
        etatCouche(id, "Chargement…");
        const fc = await fetchVegetation(ctx, r);
        if (site !== ctx) return;
        (map.getSource("vegetation") as maplibregl.GeoJSONSource).setData(fc);
        etatCouche(id, fc.features?.length ? "" : "Aucune zone de végétation BD TOPO dans le périmètre.");
      }
    } catch (err) {
      charge.delete(id);
      if (id === "canopee") canopee = null; // nouvel essai à la réactivation
      etatCouche(
        id,
        id === "canopee" && err instanceof Error && /pas encore publié/.test(err.message)
          ? "LiDAR HD pas encore publié sur ce secteur (ou CoSIA absent) : canopée non mesurable ici."
          : "Source indisponible pour le moment — ce n'est pas une absence de donnée.",
      );
    }
  }

  // --- Fiche d'un bâtiment ----------------------------------------------------------
  for (const lid of ["bati-2d", "bati-3d"]) {
    map.on("click", lid, (e) => {
      if (choixParcelles || calageEnCours() || trace !== "aucun" || e.originalEvent === evtCoupe) return; // tracé d'une coupe en cours
      const p = e.features?.[0]?.properties as Record<string, unknown> | undefined;
      if (!p) return;
      const lignes = [
        `<strong>Hauteur :</strong> ${p.connue ? `${Number(p.h).toFixed(1)} m` : `inconnue (${DEFAULT_HEIGHT_M} m supposés)`}`,
        p.usage ? `<strong>Usage :</strong> ${esc(String(p.usage))}` : "",
        p.etages ? `<strong>Étages :</strong> ${p.etages}` : "",
        p.logements ? `<strong>Logements :</strong> ${p.logements}` : "",
      ].filter(Boolean);
      new maplibregl.Popup({ maxWidth: "240px" }).setLngLat(e.lngLat).setHTML(`<div class="m3d-popup">${lignes.join("<br>")}</div>`).addTo(map);
    });
    map.on("mouseenter", lid, () => (map.getCanvas().style.cursor = "pointer"));
    map.on("mouseleave", lid, () => (map.getCanvas().style.cursor = ""));
  }

  // --- Périmètre de projet : choix des parcelles dans l'atelier ----------------------------
  // Même panneau que sous la carte du diagnostic, branché sur MapLibre ; le
  // périmètre appliqué vaut pour tout l'outil (options.onPerimetre).
  let choixParcelles: ((lat: number, lon: number) => void) | null = null;
  let cadastreAvantChoix: boolean | null = null;
  function basculerCouche(id: string, actif: boolean): void {
    const sw = root.querySelector<HTMLInputElement>(`.at-couche[data-couche="${id}"] .switch`);
    if (!sw || sw.checked === actif) return;
    sw.checked = actif;
    sw.dispatchEvent(new Event("change"));
  }
  const panneauAtelier = attachPerimetrePanel(
    q<HTMLElement>("[data-at-perimetre]"),
    {
      setSelection(onClic) {
        choixParcelles = onClic;
        map.getCanvas().style.cursor = onClic ? "crosshair" : "";
        if (onClic) {
          // Le cadastre s'affiche le temps du choix, puis revient à son état.
          cadastreAvantChoix ??= etat.get("cadastre")!.actif;
          basculerCouche("cadastre", true);
          if (map.getZoom() < 17) map.easeTo({ zoom: 17.5 });
        } else {
          if (cadastreAvantChoix !== null) basculerCouche("cadastre", cadastreAvantChoix);
          cadastreAvantChoix = null;
          (map.getSource("perimetre-selection") as maplibregl.GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features: [] });
        }
      },
      afficherSelection(parcelles) {
        (map.getSource("perimetre-selection") as maplibregl.GeoJSONSource | undefined)?.setData({
          type: "FeatureCollection",
          features: parcelles.map((x) => ({ type: "Feature", properties: { court: x.court }, geometry: { type: "MultiPolygon", coordinates: x.geometrie } })),
        });
      },
      cadrer(contour) {
        const pts = contour.flatMap((poly) => poly[0]);
        const lons = pts.map((p) => p[0]), lats = pts.map((p) => p[1]);
        map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: 80, maxZoom: 19, duration: 600 });
      },
    },
    async (p) => {
      await options.onPerimetre?.(p);
    },
  );

  // --- Disponibilité du LiDAR HD au site ------------------------------------------------
  async function afficherDispoLidar(ctx: SiteContext): Promise<void> {
    const texte = q<HTMLElement>("[data-lidar-dispo]");
    const pastille = q<HTMLElement>("[data-lidar-pastille]");
    texte.textContent = "Disponibilité du LiDAR HD : vérification…";
    texte.dataset.etat = "";
    pastille.hidden = true;
    const d = await disponibiliteLidar(ctx.lat, ctx.lon, ctx.radiusM ?? 150);
    if (site !== ctx) return;
    texte.dataset.etat = d.etat;
    pastille.dataset.etat = d.etat;
    pastille.hidden = false;
    pastille.textContent = LIBELLE_DISPO_COURT[d.etat];
    texte.textContent = texteDispoLidar(d);
  }

  // --- Site ----------------------------------------------------------------------------
  let marker: maplibregl.Marker | null = null;
  async function setSite(ctx: SiteContext): Promise<void> {
    await pret;
    const memePoint = site && site.lat === ctx.lat && site.lon === ctx.lon;
    site = ctx;
    vide.hidden = true;
    panneauAtelier.setSite(ctx);
    void afficherDispoLidar(ctx);
    const pp = ctx.perimetre;
    q<HTMLElement>(".at-site").textContent =
      `${ctx.label}${pp ? ` · périmètre de projet ${pp.surfaceM2.toLocaleString("fr-FR")} m²` : ""}${ctx.radiusM !== null ? ` · rayon ${ctx.radiusM} m` : " · échelle parcelle"}`;
    (map.getSource("perimetre-projet") as maplibregl.GeoJSONSource).setData({
      type: "FeatureCollection",
      features: pp ? [{ type: "Feature", properties: {}, geometry: { type: "MultiPolygon", coordinates: pp.contour } }] : [],
    });
    etatCouche(
      "perimetre-projet",
      pp
        ? pp.source === "import"
          ? "Contour importé."
          : `${pp.parcelles.length} parcelle${pp.parcelles.length > 1 ? "s" : ""} : ${pp.parcelles.map((x) => x.court).join(", ")}.`
        : "Aucun périmètre de projet : choisissez des parcelles dans l'onglet Diagnostic, sous la carte.",
    );
    (map.getSource("perimetre") as maplibregl.GeoJSONSource).setData({
      type: "FeatureCollection",
      features: ctx.radiusM !== null ? [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: cercle(ctx.lat, ctx.lon, ctx.radiusM) } }] : [],
    });
    coucheCourse.setSite(ctx.lat, ctx.lon, ctx.radiusM ?? 150);
    coucheCourse.setMoment(dateInput.value || today(), Number(hourInput.value));
    if (!memePoint) void sonderMillesimes(ctx);
    marker?.remove();
    marker = new maplibregl.Marker({ element: repere() }).setLngLat([ctx.lon, ctx.lat]).addTo(map);
    appliquer("repere");
    if (etat.get("carroyage")!.actif) dessinerCarroyage();
    if (!memePoint) {
      const r = ctx.radiusM ?? 150;
      map.jumpTo({ center: [ctx.lon, ctx.lat], zoom: r > 450 ? 15.3 : r > 200 ? 16.2 : 17, pitch: mode3d ? 55 : 0, bearing: mode3d ? -20 : 0 });
    }
    // Les données vectorielles dépendent du point et du rayon : on recharge.
    charge.clear();
    batimentsEnvoyes = false;
    for (const id of ["bati", "arbres", "vegetation", "ombres", "canopee"]) if (etat.get(id)!.actif) void chargerCouche(id);
    if (etat.get("ensoleillement")!.actif) void chargerCouche("bati");
    if (etat.get("ensoleillement")!.actif || etat.get("ombre-relief")!.actif) preparerRelief(ctx);
    if (etat.get("courbes")!.actif) void dessinerCourbes();
    if (etat.get("isochrones")!.actif) void dessinerIsochrones();
    if (etat.get("equipements")!.actif) void dessinerEquipements();
    if (etat.get("tc")!.actif) void dessinerTransports();
    if (etat.get("commerces")!.actif) void dessinerCommerces();
    if (etat.get("lineaire")!.actif) void dessinerLineaire();
    if (etat.get("lst")!.actif) void chargerLst();
    if (["patrimoine-mh", "patrimoine-sites", "patrimoine-spr"].some((c) => etat.get(c)!.actif)) void dessinerPatrimoine();
  }

  void pret.then(() => {
    COUCHES.forEach((c) => appliquer(c.id));
    appliquerColoration();
    compter();
    if (!site) vide.hidden = false;
  });

  /** Arbres avec l'envergure choisie : volumes 3D, ombres portées et coupe. */
  function poserArbres(): void {
    if (!arbresBruts) return;
    const f = envergure;
    const arbres = f === 1 ? arbresBruts.arbres : arbresBruts.arbres.map((a) => (a.couronne ? { ...a, couronne: a.couronne * f } : a));
    coucheArbres.setArbres(arbres, arbresBruts.lat0, arbresBruts.lon0);
    derniersArbres = { arbres, lat0: arbresBruts.lat0, lon0: arbresBruts.lon0 };
    if (profil) afficherCoupe();
    demanderOmbres();
  }
  {
    const r = q<HTMLInputElement>("[data-envergure]");
    let attente = 0;
    r.addEventListener("input", () => {
      envergure = Number(r.value) / 100;
      r.nextElementSibling!.textContent = `×${envergure.toLocaleString("fr-FR", { minimumFractionDigits: 2 })}`;
      try {
        localStorage.setItem("atelier:envergure", String(envergure));
      } catch {
        /* rien */
      }
      clearTimeout(attente);
      attente = window.setTimeout(poserArbres, 120); // ombres recalculées à la fin du geste
    });
  }

  /** Canopée en volume : surface LiDAR du site, posée sur le terrain. */
  let canopee3DPour: SiteContext | null = null;
  async function chargerCanopee3D(): Promise<void> {
    if (!site || canopee3DPour === site) return;
    const ctx = site;
    etatCouche("arbres", "Lecture de la canopée LiDAR…");
    try {
      const c = await canopeePour(ctx);
      if (site !== ctx) return;
      coucheCanopee3D.setCanopee(c.surface, ctx.lat, ctx.lon);
      canopee3DPour = ctx;
      etatCouche("arbres", `Canopée mesurée en volume (LiDAR HD, maille de ${c.surface.pasM.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} m) : ${c.canopeePct.toLocaleString("fr-FR")} % du cercle, jusqu'à ${c.hMax.toLocaleString("fr-FR")} m.`);
    } catch {
      etatCouche("arbres", "Canopée LiDAR indisponible ici (LiDAR HD pas encore publié ou service muet) : rendu « Arbres » conseillé.");
    }
  }

  // --- Mise en page et export ------------------------------------------------------
  brancherMiseEnPage({
    map,
    carte: q<HTMLElement>(".at-carte"),
    site: () => site,
    arbres3d: () => (etat.get("arbres")!.actif && rendu === "volume" ? derniersArbres : null),
    passer2D: () => q<HTMLButtonElement>('.at-mode button[data-mode="2d"]').click(),
    passer3D: () => {
      if (!mode3d) q<HTMLButtonElement>('.at-mode button[data-mode="3d"]').click();
    },
    focale: () => focale,
    // Calques de l'export SVG : une couche de l'atelier = un calque nommé.
    calque: (lid) => {
      if (lid === "fond-uni") return { cle: "fond-uni", titre: "Fond — teinte" };
      if (lid === "fond-plan") return { cle: "fond-plan", titre: "Fond — Plan IGN" };
      if (lid === "fond-photo") return { cle: "fond-photo", titre: "Fond — photo aérienne" };
      const ign = couchesIgn?.find((c) => c.layer.id === lid);
      if (ign) {
        const t = THEMES_IGN.find((x) => x.id === ign.theme)!;
        return { cle: `ign-${t.id}`, titre: `Fond composé — ${t.titre}` };
      }
      if (lid === "ombres-arbres") return { cle: "ombres", titre: "Ombres des arbres" };
      if (lid.startsWith("coupe-")) return { cle: "coupe", titre: "Coupe de terrain" };
      const c = COUCHES.find((x) => x.id === lid || couchesMap(x.id).includes(lid));
      if (!c) return null;
      if (c.id === "bati") return { cle: "bati", titre: coloration === "hauteur" ? "Bâtiments par hauteur" : coloration === "usage" ? "Bâtiments par usage" : "Bâtiments" };
      if (c.id === "cadastre" && lid === "cadastre-numeros") return { cle: "cadastre-numeros", titre: "Cadastre — numéros" };
      if (c.id === "cadastre" && lid === "cadastre-aplat") return { cle: "cadastre-aplat", titre: "Cadastre — aplat des parcelles" };
      return { cle: c.id, titre: c.id === "cosia" ? `CoSIA ${millesime}` : c.titre };
    },
    index: () => {
      if (!etat.get("commerces")!.actif || etiquettesCommerces !== "numeros" || !commercesAffiches.length) return null;
      const familles = FAMILLES_COMMERCE.filter((f) => commercesAffiches.some((c) => c.famille === f.id));
      return {
        titre: "Commerces et services en rez-de-chaussée — index",
        groupes: familles.map((f) => ({ titre: f.libelle, couleur: f.couleur, picto: pictoCommerce(f, "a", 6).toDataURL("image/png") })),
        synthese: (() => {
          const sy = syntheseCommerces();
          return {
            lignes: sy.familles.map((x) => ({ libelle: x.famille.libelle, n: x.n, pct: x.pct, couleur: x.famille.couleur })),
            pied: [
              `${sy.actifs} activités dans le rayon de ${site?.radiusM ?? "?"} m`,
              sy.vacants ? `${sy.vacants} local${sy.vacants > 1 ? "ux" : ""} vacant${sy.vacants > 1 ? "s" : ""} (${sy.tauxVacance} %)` : "",
              `Relevé : ${sy.verifies} / ${sy.total} points vérifiés`,
            ].filter(Boolean),
          };
        })(),
        lignes: commercesAffiches.map((c) => ({
          num: c.num,
          nom: c.nom || "Sans nom",
          detail: c.statut === "vacant" ? "local vacant" : c.statut === "ferme" ? "fermé" : c.statut === "autre" ? "autre activité" : c.activite,
          couleur: c.statut === "vacant" || c.statut === "ferme" || c.statut === "autre" ? "#8e8e93" : FAMILLE[c.famille].couleur,
          groupe: familles.findIndex((f) => f.id === c.famille),
          lon: c.lon,
          lat: c.lat,
        })),
      };
    },
    legende: () => {
      const items: ElementLegende[] = [];
      for (const c of COUCHES) {
        const e = etat.get(c.id)!;
        if (!e.actif || c.id === "repere") continue;
        if (c.id === "fond") {
          if (fond !== "aucun")
            items.push({
              titre: `Fond : ${FONDS[fond].titre}${fond === "compose" && photoDessous ? " sur photo aérienne" : ""}${millesimePhoto !== "actuelle" && (fond === "photo" || (fond === "compose" && photoDessous)) ? ` ${periodePhoto(millesimePhoto).titre}` : ""}`,
              source: fond === "plan" ? "IGN Plan" : fond === "compose" ? `Plan IGN vecteur${photoDessous ? `, ${sourcePhoto()}` : ""}` : sourcePhoto(),
            });
          continue;
        }
        const it: ElementLegende = { titre: c.titre, source: c.source.replace(/ \(repli.*\)$/, "") };
        if (c.id === "bati") {
          if (coloration === "hauteur") it.pastilles = [...HAUTEURS.map((h) => ({ couleur: h.color, libelle: `${h.label} m` })), { couleur: INCONNU, libelle: "hauteur inconnue" }];
          else if (coloration === "usage") it.pastilles = [...USAGES.map((u) => ({ couleur: u.color, libelle: u.valeur })), { couleur: USAGE_AUTRE, libelle: "annexe, autre" }];
          else it.pastilles = [{ couleur: NEUTRE, libelle: "bâtiment" }];
          it.titre = coloration === "hauteur" ? "Bâtiments par hauteur" : coloration === "usage" ? "Bâtiments par usage" : "Bâtiments";
        }
        if (c.id === "arbres")
          it.pastilles = [
            { couleur: "#6f9f45", libelle: sourceArbres === "lidar" ? "feuillu (LiDAR HD, CoSIA)" : "feuillu ou non renseigné (OSM)" },
            { couleur: "#2b5a38", libelle: sourceArbres === "lidar" ? "résineux (LiDAR HD, CoSIA)" : "résineux (OSM)" },
          ];
        if (c.id === "vegetation") it.pastilles = [{ couleur: "#5f9e4b", libelle: "zone de végétation" }];
        if (c.id === "cadastre" && aplatParcelles)
          it.pastilles = [
            { couleur: COULEUR_PARCELLES, libelle: "parcelles cadastrées" },
            { couleur: "#ffffff", libelle: "domaine public non cadastré" },
          ];
        if (c.id === "commerces") {
          const presentes = FAMILLES_COMMERCE.filter((f) => commercesAffiches.some((x) => x.famille === f.id && x.statut !== "vacant" && x.statut !== "ferme"));
          it.pastilles = presentes.map((f) => ({ couleur: f.couleur, libelle: f.libelle.toLowerCase() }));
          if (commercesAffiches.some((x) => x.statut === "vacant")) it.pastilles.push({ couleur: "#9a9a9e", libelle: "local vacant" });
        }
        if (c.id === "lineaire") {
          it.pastilles = [{ couleur: "#1d1d1f", libelle: "façade active (couleur de la famille du commerce)" }];
          if (commercesAffiches.some((x) => x.statut === "vacant")) it.pastilles.push({ couleur: "#8e8e93", libelle: "façade vacante" });
        }
        if (c.id === "tc") it.pastilles = tcModes.map((m) => ({ couleur: COULEURS_MODES[m], libelle: `${LIBELLES_MODES[m]} (lignes et arrêts)` }));
        if (c.id === "lst" && lstInfo) {
          const { minC, maxC } = lstInfo;
          const n = RAMPE_LST.length;
          it.titre = `Température de surface, ${datePassage(lstInfo.date)} (Landsat)`;
          it.pastilles = RAMPE_LST.map((couleur, k) => ({ couleur, libelle: `${Math.round(minC + ((maxC - minC) * k) / (n - 1))} °C` }));
        }
        if (c.id === "canopee") it.pastilles = CLASSES_HAUTEUR.map((h) => ({ couleur: h.couleur, libelle: `végétation ${h.titre}` }));
        if (c.id === "ombres") it.pastilles = [{ couleur: "#1f2a44", libelle: `ombres, ${dateInput.value} ${hourInput.value.replace(".25", "h15").replace(".5", "h30").replace(".75", "h45")} h` }];
        if (c.id === "perimetre") it.pastilles = [{ couleur: "#3a3a3c", libelle: `rayon d'analyse${site?.radiusM ? ` (${site.radiusM} m)` : ""}` }];
        if (c.id === "perimetre-projet") {
          if (!site?.perimetre) continue; // rien à légender
          it.pastilles = [{ couleur: "#c4322b", libelle: "périmètre de projet" }];
        }
        if (c.id === "esquisse") {
          if (!esquisse) continue;
          it.titre = `Esquisse : ${esquisse.nom}`;
          it.source = esquisse.calage === "fichier" ? `Document du projet, géoréférencé (${esquisse.systeme ?? "fichier joint"})` : "Document du projet, calé à la main sur deux repères";
        }
        if (c.id === "maquette") {
          if (!maquette) continue;
          it.titre = `Maquette : ${maquette.stockee.nom}`;
          it.source = maquette.stockee.georef ? "Maquette du projet, placée d'après ses coordonnées Lambert-93" : "Maquette du projet, placée à la main";
        }
        if (c.id === "cosia") it.titre = `CoSIA ${millesime}`;
        if (c.id === "carroyage") it.titre = `Carroyage Lambert-93, pas de ${pas} m`;
        items.push(it);
      }
      return items;
    },
  });

  // Accès pour les tests automatiques (lecture seule de l'état de la carte).
  (root as HTMLElement & { __carte?: maplibregl.Map }).__carte = map;

  return { setSite, resize: () => map.resize() };
}
