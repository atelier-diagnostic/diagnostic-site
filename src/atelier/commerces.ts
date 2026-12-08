// Commerces et services en rez-de-chaussée dans le rayon d'analyse : un
// pré-inventaire automatique, à confirmer par un relevé de terrain.
//
// Deux sources ouvertes, sans clé :
//  - Sirene (API Recherche d'entreprises, recherche géographique) : exhaustif
//    pour les établissements déclarés, avec leur activité (NAF) et leur enseigne ;
//    bruité (sièges domiciliés, activités sans vitrine) ;
//  - OpenStreetMap (Overpass) : les vitrines décrites depuis la rue, avec leur nom,
//    et les locaux signalés vacants.
// Les deux sont rapprochées (distance et nom) ; chaque point garde ses sources.
// Le rez-de-chaussée n'est écrit dans aucune base : seules les activités qui
// s'y tiennent d'ordinaire sont retenues, et le relevé tranche.

import { fetchJson } from "../api/client";
import { OVERPASS } from "../api/endpoints";

export type FamilleCommerce =
  | "alimentaire"
  | "chr"
  | "personne"
  | "maison"
  | "culture"
  | "sante"
  | "beaute"
  | "services"
  | "public"
  | "auto";

export const FAMILLES_COMMERCE: { id: FamilleCommerce; libelle: string; couleur: string; picto: string }[] = [
  { id: "alimentaire", libelle: "Alimentaire, commerces de bouche", couleur: "#c0392b", picto: "🥖" },
  { id: "chr", libelle: "Cafés, hôtels, restaurants", couleur: "#d9822b", picto: "🍽" },
  { id: "personne", libelle: "Équipement de la personne", couleur: "#8e44ad", picto: "👗" },
  { id: "maison", libelle: "Équipement de la maison", couleur: "#7a5c3e", picto: "🛋" },
  { id: "culture", libelle: "Culture, loisirs, presse", couleur: "#2e86c1", picto: "📚" },
  { id: "sante", libelle: "Santé", couleur: "#16a085", picto: "✚" },
  { id: "beaute", libelle: "Beauté, bien-être", couleur: "#d35d8f", picto: "✂" },
  { id: "services", libelle: "Services marchands", couleur: "#5d6d7e", picto: "🏦" },
  { id: "public", libelle: "Services publics", couleur: "#1f3a93", picto: "🏛" },
  { id: "auto", libelle: "Automobile, cycles", couleur: "#495057", picto: "🔧" },
];
export const FAMILLE: Record<FamilleCommerce, (typeof FAMILLES_COMMERCE)[number]> = Object.fromEntries(
  FAMILLES_COMMERCE.map((f) => [f.id, f]),
) as never;

/** Statut issu du relevé de terrain ; « averifier » tant que personne n'est passé. */
export type StatutCommerce = "averifier" | "confirme" | "vacant" | "autre" | "ferme";
export const STATUTS: { id: StatutCommerce; libelle: string }[] = [
  { id: "averifier", libelle: "À vérifier" },
  { id: "confirme", libelle: "Confirmé" },
  { id: "vacant", libelle: "Vacant" },
  { id: "autre", libelle: "Autre activité" },
  { id: "ferme", libelle: "Fermé, disparu" },
];

// --- Activités de rez-de-chaussée (NAF rév. 2) -----------------------------------------
/** Code NAF → famille et libellé court. Seules ces activités sont demandées à Sirene. */
export const NAF_RDC: Record<string, [FamilleCommerce, string]> = {
  // Alimentaire
  "10.13B": ["alimentaire", "Charcuterie"],
  "10.71B": ["alimentaire", "Boulangerie (cuisson)"],
  "10.71C": ["alimentaire", "Boulangerie-pâtisserie"],
  "10.71D": ["alimentaire", "Pâtisserie"],
  "47.11B": ["alimentaire", "Alimentation générale"],
  "47.11C": ["alimentaire", "Supérette"],
  "47.11D": ["alimentaire", "Supermarché"],
  "47.11F": ["alimentaire", "Hypermarché"],
  "47.21Z": ["alimentaire", "Fruits et légumes"],
  "47.22Z": ["alimentaire", "Boucherie"],
  "47.23Z": ["alimentaire", "Poissonnerie"],
  "47.24Z": ["alimentaire", "Pain, pâtisserie, confiserie"],
  "47.25Z": ["alimentaire", "Boissons, cave"],
  "47.29Z": ["alimentaire", "Autre alimentaire"],
  "56.21Z": ["alimentaire", "Traiteur"],
  // Cafés, hôtels, restaurants
  "55.10Z": ["chr", "Hôtel"],
  "56.10A": ["chr", "Restaurant"],
  "56.10B": ["chr", "Cafétéria"],
  "56.10C": ["chr", "Restauration rapide"],
  "56.30Z": ["chr", "Bar, café"],
  // Équipement de la personne
  "47.71Z": ["personne", "Habillement"],
  "47.72A": ["personne", "Chaussures"],
  "47.72B": ["personne", "Maroquinerie"],
  "47.77Z": ["personne", "Horlogerie, bijouterie"],
  // Équipement de la maison
  "47.41Z": ["maison", "Informatique"],
  "47.42Z": ["maison", "Téléphonie"],
  "47.43Z": ["maison", "Audio, vidéo"],
  "47.51Z": ["maison", "Textiles"],
  "47.52A": ["maison", "Quincaillerie"],
  "47.52B": ["maison", "Bricolage"],
  "47.53Z": ["maison", "Tapis, revêtements"],
  "47.54Z": ["maison", "Électroménager"],
  "47.59A": ["maison", "Meubles"],
  "47.59B": ["maison", "Équipement du foyer"],
  "47.76Z": ["maison", "Fleurs, plantes, animalerie"],
  "47.79Z": ["maison", "Occasion, brocante"],
  // Culture, loisirs, presse
  "47.26Z": ["culture", "Tabac"],
  "47.61Z": ["culture", "Librairie"],
  "47.62Z": ["culture", "Presse, papeterie"],
  "47.63Z": ["culture", "Musique, vidéo"],
  "47.64Z": ["culture", "Sport"],
  "47.65Z": ["culture", "Jeux, jouets"],
  "47.78B": ["culture", "Photo"],
  "47.78C": ["culture", "Commerce spécialisé (art, cadeaux…)"],
  "59.14Z": ["culture", "Cinéma"],
  "93.13Z": ["culture", "Salle de sport"],
  // Santé
  "47.73Z": ["sante", "Pharmacie"],
  "47.74Z": ["sante", "Articles médicaux, orthopédie"],
  "47.78A": ["sante", "Optique"],
  "75.00Z": ["sante", "Vétérinaire"],
  "86.21Z": ["sante", "Médecin généraliste"],
  "86.22B": ["sante", "Médecin spécialiste"],
  "86.22C": ["sante", "Médecin spécialiste"],
  "86.23Z": ["sante", "Dentiste"],
  "86.90B": ["sante", "Laboratoire d'analyses"],
  "86.90D": ["sante", "Infirmier"],
  "86.90E": ["sante", "Kinésithérapeute, rééducation"],
  "86.90F": ["sante", "Autre santé"],
  // Beauté, bien-être
  "47.75Z": ["beaute", "Parfumerie, cosmétiques"],
  "96.02A": ["beaute", "Coiffure"],
  "96.02B": ["beaute", "Institut de beauté"],
  "96.04Z": ["beaute", "Bien-être"],
  // Services marchands
  "64.19Z": ["services", "Banque"],
  "66.22Z": ["services", "Assurance"],
  "68.31Z": ["services", "Agence immobilière"],
  "79.11Z": ["services", "Agence de voyages"],
  "74.20Z": ["services", "Photographe"],
  "82.19Z": ["services", "Photocopie, reprographie"],
  "85.53Z": ["services", "Auto-école"],
  "95.12Z": ["services", "Réparation (communication)"],
  "95.21Z": ["services", "Réparation (électronique)"],
  "95.22Z": ["services", "Réparation (électroménager)"],
  "95.23Z": ["services", "Cordonnerie"],
  "95.25Z": ["services", "Réparation (horlogerie)"],
  "95.29Z": ["services", "Réparation (autres)"],
  "96.01B": ["services", "Pressing, blanchisserie"],
  "96.03Z": ["services", "Pompes funèbres"],
  "96.09Z": ["services", "Autre service à la personne"],
  "77.21Z": ["services", "Location d'articles de loisirs"],
  // Services publics
  "53.10Z": ["public", "La Poste"],
  "84.11Z": ["public", "Administration"],
  "84.24Z": ["public", "Police"],
  // Automobile, cycles
  "45.11Z": ["auto", "Vente d'automobiles"],
  "45.20A": ["auto", "Garage"],
  "45.20B": ["auto", "Garage"],
  "45.32Z": ["auto", "Pièces automobiles"],
  "45.40Z": ["auto", "Motos"],
  "47.30Z": ["auto", "Station-service"],
};

// --- OpenStreetMap ----------------------------------------------------------------------
const OSM_AMENITY: Record<string, FamilleCommerce> = {
  restaurant: "chr", cafe: "chr", bar: "chr", pub: "chr", fast_food: "chr", ice_cream: "chr", biergarten: "chr",
  pharmacy: "sante", doctors: "sante", dentist: "sante", clinic: "sante", veterinary: "sante",
  bank: "services", bureau_de_change: "services", driving_school: "services",
  post_office: "public", townhall: "public", police: "public",
  cinema: "culture", theatre: "culture", library: "culture",
  fuel: "auto", car_wash: "auto",
};
const OSM_SHOP: [RegExp, FamilleCommerce][] = [
  [/^(bakery|pastry|butcher|cheese|confectionery|convenience|deli|farm|greengrocer|seafood|supermarket|wine|alcohol|beverages|coffee|tea|chocolate|frozen_food|health_food|spices|organic|food|general|pasta)$/, "alimentaire"],
  [/^(clothes|shoes|bag|jewelry|watches|leather|fashion_accessories|boutique|baby_goods|tailor)$/, "personne"],
  [/^(furniture|interior_decoration|houseware|hardware|doityourself|electronics|computer|mobile_phone|appliance|kitchen|bed|curtain|carpet|lighting|florist|garden_centre|pet|second_hand|antiques|charity|frame|tiles|paint|bathroom_furnishing|hifi)$/, "maison"],
  [/^(books|newsagent|stationery|tobacco|e-cigarette|toys|games|sports|outdoor|music|musical_instrument|video_games|photo|art|gift|craft|lottery|bicycle_rental)$/, "culture"],
  [/^(optician|chemist|medical_supply|hearing_aids|herbalist|nutrition_supplements)$/, "sante"],
  [/^(hairdresser|beauty|cosmetics|perfumery|massage|tattoo|hairdresser_supply|nails)$/, "beaute"],
  [/^(dry_cleaning|laundry|travel_agency|estate_agent|copyshop|funeral_directors|shoe_repair|repair|locksmith|insurance|money_lender|pawnbroker|rental)$/, "services"],
  [/^(car|car_repair|car_parts|motorcycle|bicycle|tyres)$/, "auto"],
];
function familleOsm(t: Record<string, string>): FamilleCommerce | null {
  if (t.amenity && OSM_AMENITY[t.amenity]) return OSM_AMENITY[t.amenity];
  if (t.tourism === "hotel" || t.tourism === "guest_house") return "chr";
  if (t.healthcare) return "sante";
  if (t.office && /^(estate_agent|insurance|travel_agent)$/.test(t.office)) return "services";
  if (t.craft === "hairdresser" || t.craft === "beautician") return "beaute";
  if (t.craft && /^(bakery|confectionery|caterer)$/.test(t.craft)) return "alimentaire";
  const s = t.shop;
  if (s) for (const [re, f] of OSM_SHOP) if (re.test(s)) return f;
  return s ? "services" : null;
}

// --- Modèle -------------------------------------------------------------------------------
export interface Commerce {
  /** Identifiant stable : siret, osm:n123, ou ajout:… pour un ajout de terrain. */
  id: string;
  nom: string;
  famille: FamilleCommerce;
  activite: string;
  adresse: string;
  lon: number;
  lat: number;
  sources: ("sirene" | "osm" | "terrain")[];
  siret?: string;
  osm?: string;
  /** Local signalé vacant dans OSM (shop=vacant, disused:shop). */
  vacantOsm?: boolean;
  /** Indices faibles (entrepreneur individuel sans enseigne à son siège : activité peut-être à domicile). */
  douteux?: boolean;
  /** Établissements regroupés en un point (cabinet, même adresse). */
  membres?: string[];
}

interface EtabSirene {
  siret: string;
  activite_principale: string;
  adresse: string;
  latitude: string | null;
  longitude: string | null;
  liste_enseignes: string[] | null;
  nom_commercial: string | null;
  est_siege: boolean;
  etat_administratif: string;
}
interface ResultatSirene {
  nom_complet: string;
  nature_juridique?: string;
  matching_etablissements: EtabSirene[];
}

const ENDPOINT_SIRENE = "https://recherche-entreprises.api.gouv.fr/near_point";

/** Établissements actifs des activités de rez-de-chaussée dans le rayon (pages de 25). */
async function chargerSirene(lat: number, lon: number, rayonM: number, progres?: (p: string) => void): Promise<Commerce[]> {
  const codes = Object.keys(NAF_RDC);
  // Plusieurs requêtes de codes : l'adresse reste courte, la pagination aussi.
  const lots: string[][] = [];
  for (let i = 0; i < codes.length; i += 30) lots.push(codes.slice(i, i + 30));
  const out = new Map<string, Commerce>();
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let n = 0;
  for (const lot of lots) {
    for (let page = 1; page <= 40; page++) {
      const url =
        `${ENDPOINT_SIRENE}?lat=${lat.toFixed(6)}&long=${lon.toFixed(6)}&radius=${(rayonM / 1000).toFixed(3)}` +
        `&activite_principale=${lot.join(",")}&etat_administratif=A&per_page=25&page=${page}&limite_matching_etablissements=100`;
      const r = await fetchJson<{ results: ResultatSirene[]; total_pages: number }>(url, {
        cacheKey: "sirene:near-v1",
        ttlMs: 7 * 24 * 60 * 60 * 1000,
        timeoutMs: 20_000,
        retries: 2,
      });
      for (const ent of r.results ?? []) {
        for (const e of ent.matching_etablissements ?? []) {
          const naf = NAF_RDC[e.activite_principale];
          if (!naf || e.etat_administratif !== "A" || !e.latitude || !e.longitude) continue;
          const enseigne = e.liste_enseignes?.find(Boolean) ?? e.nom_commercial ?? null;
          out.set(e.siret, {
            id: e.siret,
            siret: e.siret,
            nom: titre(enseigne ?? ent.nom_complet),
            famille: naf[0],
            activite: naf[1],
            adresse: titre(e.adresse.replace(/\s\d{5}\s.*$/, "")),
            lat: Number(e.latitude),
            lon: Number(e.longitude),
            sources: ["sirene"],
            // Entrepreneur individuel sans enseigne, à son siège : peut-être une
            // activité exercée à domicile ou une simple domiciliation.
            douteux: e.est_siege && !enseigne && (ent.nature_juridique ?? "").startsWith("1"),
          });
        }
      }
      n++;
      progres?.(`Sirene : ${out.size} établissements…`);
      if (page >= (r.total_pages ?? 1)) break;
      await pause(160); // 7 requêtes par seconde au plus
    }
  }
  void n;
  return [...out.values()];
}

/** Vitrines OSM dans le rayon (commerces, restauration, santé, services, vacants). */
async function chargerOsm(lat: number, lon: number, rayonM: number): Promise<Commerce[]> {
  const a = `(around:${Math.round(rayonM)},${lat.toFixed(6)},${lon.toFixed(6)})`;
  const q = `[out:json][timeout:60];
(
  nwr["shop"]${a};
  nwr["disused:shop"]${a};
  nwr["amenity"~"^(${Object.keys(OSM_AMENITY).join("|")})$"]${a};
  nwr["healthcare"]${a};
  nwr["office"~"^(estate_agent|insurance|travel_agent)$"]${a};
  nwr["craft"~"^(hairdresser|beautician|bakery|confectionery|caterer)$"]${a};
  nwr["tourism"~"^(hotel|guest_house)$"]${a};
);
out center tags;`;
  const data = await fetchJson<{ elements: { type: string; id: number; lat?: number; lon?: number; center?: { lat: number; lon: number }; tags?: Record<string, string> }[] }>(
    `${OVERPASS}?data=${encodeURIComponent(q)}`,
    { cacheKey: "overpass:commerces-v1", ttlMs: 7 * 24 * 60 * 60 * 1000, timeoutMs: 75_000, retries: 2 },
  );
  const out: Commerce[] = [];
  for (const el of data.elements) {
    const t = el.tags ?? {};
    const p = el.lat !== undefined ? { lat: el.lat, lon: el.lon! } : el.center;
    if (!p) continue;
    const vacant = t.shop === "vacant" || !!t["disused:shop"];
    const famille = vacant ? (familleOsm({ shop: t["disused:shop"] ?? "" }) ?? "services") : familleOsm(t);
    if (!famille) continue;
    const id = `osm:${el.type[0]}${el.id}`;
    const adresse = [t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" ");
    out.push({
      id,
      osm: id,
      nom: t.name ?? t.brand ?? (vacant ? "Local vacant" : ""),
      famille,
      activite: libelleOsm(t),
      adresse,
      lat: p.lat,
      lon: p.lon,
      sources: ["osm"],
      vacantOsm: vacant,
    });
  }
  return out;
}

function libelleOsm(t: Record<string, string>): string {
  const v = t.shop ?? t.amenity ?? t.healthcare ?? t.office ?? t.craft ?? t.tourism ?? "";
  return v === "vacant" ? "Local vacant" : v.replace(/_/g, " ");
}

/** Majuscules de Sirene → casse de titre. */
function titre(s: string): string {
  if (s !== s.toUpperCase()) return s;
  return s.toLowerCase().replace(/(^|[\s'’\-(])([a-zàâäçéèêëîïôöùûü])/g, (_m, a, b) => a + b.toUpperCase());
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter((m) => m.length > 2 && !/^(les|des|sas|sarl|eurl|chez|the)$/.test(m));

/** Deux mots identiques à une lettre près (Saroche / Sarroche). */
function proches(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 5) return false;
  let i = 0, j = 0, ecarts = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) (i++, j++);
    else {
      if (++ecarts > 1) return false;
      if (a.length > b.length) i++;
      else if (b.length > a.length) j++;
      else (i++, j++);
    }
  }
  return ecarts + (a.length - i) + (b.length - j) <= 1;
}

function ressemblance(a: string, b: string): number {
  const x = norm(a), y = norm(b);
  if (!x.length || !y.length) return 0;
  let c = 0;
  for (const m of new Set(x)) if (y.some((n) => proches(m, n))) c++;
  return c / Math.min(new Set(x).size, new Set(y).size);
}

/**
 * Cabinets : plusieurs professionnels de santé (ou établissements d'une même
 * activité) inscrits à la même adresse ne font qu'un point, qui les compte.
 */
function regrouper(liste: Commerce[]): Commerce[] {
  const groupes = new Map<string, Commerce[]>();
  const out: Commerce[] = [];
  for (const c of liste) {
    if (c.sources.length !== 1 || c.sources[0] !== "sirene") {
      out.push(c);
      continue;
    }
    const cle = `${c.lat.toFixed(5)},${c.lon.toFixed(5)}|${c.famille === "sante" ? "sante" : c.activite}`;
    (groupes.get(cle) ?? groupes.set(cle, []).get(cle)!).push(c);
  }
  for (const g of groupes.values()) {
    if (g.length === 1) {
      out.push(g[0]);
      continue;
    }
    const activites = [...new Set(g.map((c) => c.activite))];
    out.push({
      ...g[0],
      nom: g[0].famille === "sante" ? `Cabinet (${g.length} professionnels)` : `${g[0].nom} et ${g.length - 1} autre${g.length > 2 ? "s" : ""}`,
      activite: activites.join(", "),
      douteux: g.every((c) => c.douteux),
      membres: g.map((c) => `${c.nom} (${c.activite})`),
    });
  }
  return out;
}

/** Points superposés (même adresse géocodée) : écartés en couronne de quelques mètres pour rester cliquables. */
function ecarter(liste: Commerce[]): Commerce[] {
  const piles = new Map<string, Commerce[]>();
  for (const c of liste) {
    const cle = `${c.lat.toFixed(5)},${c.lon.toFixed(5)}`;
    (piles.get(cle) ?? piles.set(cle, []).get(cle)!).push(c);
  }
  for (const p of piles.values()) {
    if (p.length < 2) continue;
    const r = 3 + p.length * 0.8; // mètres
    p.forEach((c, k) => {
      const a = (2 * Math.PI * k) / p.length;
      c.lat += (r * Math.cos(a)) / 111_320;
      c.lon += (r * Math.sin(a)) / (111_320 * Math.cos((c.lat * Math.PI) / 180));
    });
  }
  return liste;
}

function distanceM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const k = Math.PI / 180;
  const dx = (b.lon - a.lon) * k * Math.cos(((a.lat + b.lat) / 2) * k);
  const dy = (b.lat - a.lat) * k;
  return Math.hypot(dx, dy) * 6_371_000;
}

/**
 * Rapprochement : une vitrine OSM et un établissement Sirene ne font qu'un si
 * leurs noms se ressemblent à moins de 60 m, ou s'ils sont de la même famille
 * à moins de 12 m. Le nom et la position d'OSM (la vitrine) priment ; Sirene
 * apporte l'activité et le siret.
 */
export function fusionner(sirene: Commerce[], osm: Commerce[]): Commerce[] {
  const restants = new Set(sirene);
  const out: Commerce[] = [];
  for (const o of osm) {
    let meilleur: Commerce | null = null, score = 0;
    for (const s of restants) {
      const d = distanceM(o, s);
      if (d > 60) continue;
      const r = ressemblance(o.nom, s.nom);
      const sc = r >= 0.5 ? 2 + r - d / 100 : s.famille === o.famille && d < 12 ? 1 - d / 100 : 0;
      if (sc > score) (score = sc), (meilleur = s);
    }
    if (meilleur) {
      restants.delete(meilleur);
      out.push({
        ...o,
        nom: o.nom || meilleur.nom,
        activite: meilleur.activite,
        famille: o.vacantOsm ? o.famille : meilleur.famille,
        adresse: o.adresse || meilleur.adresse,
        siret: meilleur.siret,
        sources: ["sirene", "osm"],
        douteux: false,
      });
    } else out.push(o);
  }
  for (const s of restants) out.push(s);
  return out;
}

export interface Inventaire {
  commerces: Commerce[];
  sirene: number | null;
  osm: number | null;
  erreurs: string[];
}

export async function chargerCommerces(lat: number, lon: number, rayonM: number, progres?: (p: string) => void): Promise<Inventaire> {
  const erreurs: string[] = [];
  const [s, o] = await Promise.all([
    chargerSirene(lat, lon, rayonM, progres).catch(() => (erreurs.push("Sirene"), null)),
    chargerOsm(lat, lon, rayonM).catch(() => (erreurs.push("OpenStreetMap"), null)),
  ]);
  if (!s && !o) throw new Error("Aucune source n'a répondu");
  // Dans le cercle seulement (Sirene compte large).
  const dedans = (c: Commerce) => distanceM({ lat, lon }, c) <= rayonM;
  return { commerces: ecarter(regrouper(fusionner((s ?? []).filter(dedans), (o ?? []).filter(dedans)))), sirene: s?.length ?? null, osm: o?.length ?? null, erreurs };
}

// --- Relevé de terrain (gardé dans le navigateur) ---------------------------------------
export interface Releve {
  statut: StatutCommerce;
  famille?: FamilleCommerce;
  nom?: string;
  note?: string;
  date: string;
}
export interface DonneesReleve {
  releves: Record<string, Releve>;
  ajouts: Commerce[];
}
const CLE_RELEVE = "atelier:releve-commerces:v1";

export function lireReleve(): DonneesReleve {
  try {
    const v = JSON.parse(localStorage.getItem(CLE_RELEVE) ?? "null");
    if (v && typeof v === "object") return { releves: v.releves ?? {}, ajouts: v.ajouts ?? [] };
  } catch {
    /* rien */
  }
  return { releves: {}, ajouts: [] };
}
export function ecrireReleve(d: DonneesReleve): boolean {
  try {
    localStorage.setItem(CLE_RELEVE, JSON.stringify(d));
    return true;
  } catch {
    return false;
  }
}

/** Commerce tel que le relevé le corrige. */
export function appliquerReleve(c: Commerce, r?: Releve): Commerce & { statut: StatutCommerce } {
  return {
    ...c,
    nom: r?.nom ?? c.nom,
    famille: r?.famille ?? c.famille,
    statut: r?.statut ?? (c.vacantOsm ? "vacant" : "averifier"),
  };
}

export function versCsv(liste: (Commerce & { statut: StatutCommerce; note?: string })[]): string {
  const cel = (v: unknown) => {
    const s = String(v ?? "");
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lignes = [["id", "nom", "famille", "activite", "adresse", "statut", "sources", "siret", "note", "longitude", "latitude"].join(";")];
  for (const c of liste)
    lignes.push(
      [c.id, c.nom, FAMILLE[c.famille].libelle, c.activite, c.adresse, STATUTS.find((s) => s.id === c.statut)?.libelle, c.sources.join("+"), c.siret ?? "", c.note ?? "", c.lon.toFixed(6), c.lat.toFixed(6)]
        .map(cel)
        .join(";"),
    );
  return "﻿" + lignes.join("\n");
}

// --- Linéaire actif des façades -------------------------------------------------------------
type Pt = [number, number];

/** Parcelles cadastrales (Parcellaire Express) dans un carré autour du site : ce qui n'en fait pas partie est l'espace public. */
export async function chargerParcelles(lat: number, lon: number, rayonM: number): Promise<{ lon: number; lat: number }[][]> {
  const r = rayonM + 60;
  const dLat = r / 110_540, dLon = r / (111_320 * Math.cos((lat * Math.PI) / 180));
  const url =
    `https://data.geopf.fr/wfs/ows?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES=CADASTRALPARCELS.PARCELLAIRE_EXPRESS:parcelle` +
    `&OUTPUTFORMAT=application/json&SRSNAME=EPSG:4326&COUNT=5000&BBOX=${(lon - dLon).toFixed(6)},${(lat - dLat).toFixed(6)},${(lon + dLon).toFixed(6)},${(lat + dLat).toFixed(6)},EPSG:4326`;
  const fc = await fetchJson<GeoJSON.FeatureCollection>(url, { cacheKey: "wfs:parcelles-lineaire", ttlMs: 30 * 24 * 60 * 60 * 1000, timeoutMs: 30_000, retries: 2 });
  const out: { lon: number; lat: number }[][] = [];
  for (const f of fc.features) {
    const g = f.geometry;
    const polys = g?.type === "Polygon" ? [g.coordinates] : g?.type === "MultiPolygon" ? g.coordinates : [];
    for (const p of polys) if (p[0]) out.push(p[0].map(([x, y]) => ({ lon: x, lat: y })));
  }
  return out;
}

/**
 * Façades occupées. Le point d'un commerce est souvent celui de l'adresse,
 * parfois au milieu du bâtiment ; on cherche donc la façade sur rue :
 *  1. un mur sur l'espace public (devant lui, ni bâtiment ni parcelle cadastrée)
 *     du bâtiment qui contient le point, ou du plus proche ;
 *  2. à défaut, un mur sur l'espace public à moins de 30 m (point au fond
 *     de l'îlot : la vitrine est sur la rue la plus proche) ;
 *  3. à défaut (sans cadastre), le mur extérieur non mitoyen le plus proche.
 * Le mur entier est tracé, à la couleur de la famille ; vacant en gris.
 */
export function lineaireActif(
  liste: { famille: FamilleCommerce; statut: StatutCommerce; lon: number; lat: number }[],
  batiments: { lon: number; lat: number }[][],
  lat0: number,
  parcelles: { lon: number; lat: number }[][] = [],
): { geojson: GeoJSON.FeatureCollection; actifM: number; vacantM: number } {
  const kx = 111_320 * Math.cos((lat0 * Math.PI) / 180), ky = 110_540;
  const versXY = (l: { lon: number; lat: number }[][]) => l.map((b) => b.map((p) => [p.lon * kx, p.lat * ky] as Pt));
  const boite = (p: Pt[]) => {
    const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  };
  const polys = versXY(batiments), bPolys = polys.map(boite);
  const parc = versXY(parcelles), bParc = parc.map(boite);
  const dansPoly = (q: Pt, p: Pt[]) => {
    let c = false;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++)
      if (p[i][1] > q[1] !== p[j][1] > q[1] && q[0] < ((p[j][0] - p[i][0]) * (q[1] - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) c = !c;
    return c;
  };
  const dansUn = (q: Pt, ps: Pt[][], bs: number[][]) => ps.some((p, k) => q[0] >= bs[k][0] && q[0] <= bs[k][2] && q[1] >= bs[k][1] && q[1] <= bs[k][3] && dansPoly(q, p));
  const avecCadastre = parc.length > 0;
  /** Côté d'un mur : 0 mitoyen, 1 extérieur (cour, jardin), 2 sur l'espace public. */
  const cacheMur = new Map<string, number>();
  const natureMur = (k: number, i: number): number => {
    const cle = `${k}:${i}`;
    const v = cacheMur.get(cle);
    if (v !== undefined) return v;
    const a = polys[k][i], b = polys[k][i + 1];
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
    let n = 0;
    // Devant le mur, à 2 m puis 3,5 m : la BD TOPO et le cadastre diffèrent
    // souvent d'un à deux mètres, la façade peut être en retrait de la limite.
    for (const sgn of [1, -1])
      for (const e of [2, 3.5]) {
        const q: Pt = [a[0] + dx / 2 + (sgn * dy * e) / L, a[1] + dy / 2 - (sgn * dx * e) / L];
        if (dansUn(q, polys, bPolys)) continue;
        n = Math.max(n, avecCadastre && !dansUn(q, parc, bParc) ? 2 : 1);
      }
    cacheMur.set(cle, n);
    return n;
  };
  const distMur = (q: Pt, k: number, i: number) => {
    const a = polys[k][i], b = polys[k][i + 1];
    const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
    const t = Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / L2));
    return Math.hypot(q[0] - a[0] - t * dx, q[1] - a[1] - t * dy);
  };
  const murs = new Map<string, { a: Pt; b: Pt; famille: FamilleCommerce; vacant: boolean; n: number }>();
  for (const c of liste) {
    if (c.statut === "ferme" || c.statut === "autre") continue;
    const q: Pt = [c.lon * kx, c.lat * ky];
    // Bâtiments voisins et leurs murs (≥ 1,5 m), avec distance et nature.
    const cands: { k: number; i: number; d: number; n: number }[] = [];
    polys.forEach((p, k) => {
      const b = bPolys[k];
      if (q[0] < b[0] - 30 || q[0] > b[2] + 30 || q[1] < b[1] - 30 || q[1] > b[3] + 30) return;
      for (let i = 0; i < p.length - 1; i++) {
        if (Math.hypot(p[i + 1][0] - p[i][0], p[i + 1][1] - p[i][1]) < 1.5) continue;
        const d = distMur(q, k, i);
        if (d <= 30) cands.push({ k, i, d, n: -1 });
      }
    });
    if (!cands.length) continue;
    for (const m of cands) m.n = natureMur(m.k, m.i);
    const contenant = polys.findIndex((p, k) => q[0] >= bPolys[k][0] && q[0] <= bPolys[k][2] && q[1] >= bPolys[k][1] && q[1] <= bPolys[k][3] && dansPoly(q, p));
    const proche = contenant >= 0 ? contenant : cands.reduce((m, x) => (x.d < m.d ? x : m)).k;
    const plusProche = (l: typeof cands) => (l.length ? l.reduce((m, x) => (x.d < m.d ? x : m)) : null);
    const choix =
      plusProche(cands.filter((m) => m.k === proche && m.n === 2)) ??
      plusProche(cands.filter((m) => m.n === 2)) ??
      plusProche(cands.filter((m) => m.n >= 1 && m.d <= 20));
    if (!choix) continue;
    const cle = `${choix.k}:${choix.i}`;
    const vacant = c.statut === "vacant";
    const m = murs.get(cle);
    if (m) {
      m.n++;
      if (m.vacant && !vacant) (m.vacant = false), (m.famille = c.famille);
    } else murs.set(cle, { a: polys[choix.k][choix.i], b: polys[choix.k][choix.i + 1], famille: c.famille, vacant, n: 1 });
  }
  let actifM = 0, vacantM = 0;
  const features: GeoJSON.Feature[] = [];
  for (const m of murs.values()) {
    const L = Math.hypot(m.b[0] - m.a[0], m.b[1] - m.a[1]);
    if (m.vacant) vacantM += L;
    else actifM += L;
    features.push({
      type: "Feature",
      properties: { couleur: m.vacant ? "#8e8e93" : FAMILLE[m.famille].couleur, vacant: m.vacant, n: m.n },
      geometry: { type: "LineString", coordinates: [m.a, m.b].map(([x, y]) => [x / kx, y / ky]) },
    });
  }
  return { geojson: { type: "FeatureCollection", features }, actifM, vacantM };
}

/**
 * Points tombés sur l'espace public (vitrine d'OpenStreetMap posée sur la
 * terrasse, adresse géocodée au milieu de la rue) : ramenés à 2,5 m à
 * l'intérieur de la parcelle la plus proche (à moins de 30 m), donc devant
 * leur façade.
 */
export function recalerDansParcelles<T extends { lon: number; lat: number }>(liste: T[], parcelles: { lon: number; lat: number }[][], lat0: number): number {
  if (!parcelles.length) return 0;
  const kx = 111_320 * Math.cos((lat0 * Math.PI) / 180), ky = 110_540;
  const parc = parcelles.map((p) => p.map((q) => [q.lon * kx, q.lat * ky] as Pt));
  const bo = parc.map((p) => {
    const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  });
  const dans = (q: Pt, p: Pt[]) => {
    let c = false;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++)
      if (p[i][1] > q[1] !== p[j][1] > q[1] && q[0] < ((p[j][0] - p[i][0]) * (q[1] - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) c = !c;
    return c;
  };
  let n = 0;
  for (const c of liste) {
    const q: Pt = [c.lon * kx, c.lat * ky];
    if (parc.some((p, k) => q[0] >= bo[k][0] && q[0] <= bo[k][2] && q[1] >= bo[k][1] && q[1] <= bo[k][3] && dans(q, p))) continue;
    let best: { P: Pt; d: number } | null = null;
    parc.forEach((p, k) => {
      if (q[0] < bo[k][0] - 30 || q[0] > bo[k][2] + 30 || q[1] < bo[k][1] - 30 || q[1] > bo[k][3] + 30) return;
      for (let i = 0; i < p.length - 1; i++) {
        const a = p[i], b = p[i + 1];
        const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
        if (!L2) continue;
        const t = Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / L2));
        const P: Pt = [a[0] + t * dx, a[1] + t * dy];
        const d = Math.hypot(q[0] - P[0], q[1] - P[1]);
        if (d <= 30 && (!best || d < best.d)) best = { P, d };
      }
    });
    if (!best) continue;
    const { P, d } = best as { P: Pt; d: number };
    const u: Pt = d > 0.01 ? [(P[0] - q[0]) / d, (P[1] - q[1]) / d] : [0, 0];
    c.lon = (P[0] + u[0] * 2.5) / kx;
    c.lat = (P[1] + u[1] * 2.5) / ky;
    n++;
  }
  return n;
}
