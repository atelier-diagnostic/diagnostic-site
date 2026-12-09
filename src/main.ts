// Point d'entrée : câble la recherche, le rayon d'analyse, la carte,
// l'exécution des modules et l'export. Pour ajouter un module : l'importer,
// l'enregistrer ci-dessous, et déclarer sa portée ("site" ou "quartier").
import "leaflet/dist/leaflet.css";
import "./styles.css";

import type { SiteContext } from "./core/types";
import { buildSiteContext } from "./core/site-context";
import {
  registerModule,
  getModules,
  runModule,
  collectExportBlocks,
  clearResults,
} from "./core/module-registry";
import {
  initMap,
  focusSite,
  updateAnalysisCircle,
  getMapElement,
  setMarkerMovedHandler,
  resetMarker,
  moveSiteMarker,
  updatePerimetreLayer,
  cadrerPerimetre,
  setSelectionParcelles,
  afficherSelection,
} from "./map/map";
import { relire, memoriser, type Perimetre } from "./core/perimetre";
import { disponibiliteLidar, texteDispoLidar, LIBELLE_DISPO_COURT } from "./core/lidar-dispo";
import { attachPerimetrePanel, resumePerimetre } from "./ui/perimetre-panel";
import { manualPoint, type GeocodeResult } from "./core/geocode";
import { distanceMeters } from "./core/geo";
import { generateReport } from "./export/report";
import { synthesizeFromRegistry, syntheseToExportBlock } from "./synthese";
import { renderSynthese } from "./synthese/render";
import { attachAddressAutocomplete } from "./ui/address-autocomplete";
import { attachRadiusControl } from "./ui/radius-control";
import { moduleIcon } from "./ui/icons";
import { initTheme } from "./ui/theme";
import { initCacheMeteo } from "./ui/cache-meteo";

// --- Enregistrement des modules ---------------------------------------------
import { climatModule } from "./modules/climat";
import { ventModule } from "./modules/vent";
import { eauModule } from "./modules/eau";
import { natureModule } from "./modules/nature";
import { urbanismeModule } from "./modules/urbanisme";
import { soleilModule } from "./modules/soleil";
import { reglementaireModule } from "./modules/reglementaire";
import { mobilitesModule } from "./modules/mobilites";
registerModule(climatModule); // scope "site"
registerModule(ventModule); // scope "site"
registerModule(eauModule); // scope "site" (bâtiment, indépendant du rayon quartier)
registerModule(reglementaireModule); // scope "site" (zonage/SUP/risques propres au point)
registerModule(natureModule); // scope "quartier"
registerModule(urbanismeModule); // scope "quartier"
registerModule(soleilModule); // scope "quartier" (masques bâtis + héliodon 3D)
registerModule(mobilitesModule); // scope "quartier"

// --- Références DOM ----------------------------------------------------------
const form = document.getElementById("search-form") as HTMLFormElement;
const input = document.getElementById("search-input") as HTMLInputElement;
const modulesEl = document.getElementById("modules") as HTMLElement;
const siteInfoEl = document.getElementById("site-info") as HTMLElement;
const syntheseEl = document.getElementById("synthese") as HTMLElement;
const exportBtn = document.getElementById("export-btn") as HTMLButtonElement;
const mapContainer = document.getElementById("map") as HTMLElement;

let currentCtx: SiteContext | null = null;
/** Élément DOM du corps de chaque module, pour le rafraîchir sans tout reconstruire. */
const moduleBodies = new Map<string, HTMLElement>();

initMap(mapContainer);
initTheme(document.getElementById("theme-btn") as HTMLButtonElement);
initCacheMeteo(document.getElementById("cache-btn") as HTMLButtonElement);
// L'onglet affiché au chargement suit l'adresse (#atelier) ; après les déclarations.
queueMicrotask(() => void router());

// --- Onglets : Diagnostic / Atelier cartographique --------------------------
// L'atelier (MapLibre, ~1 Mo) n'est chargé qu'à la première ouverture.
const vueDiagnostic = document.getElementById("vue-diagnostic") as HTMLElement;
const vueAtelier = document.getElementById("vue-atelier") as HTMLElement;
const lienAtelier = document.querySelector<HTMLAnchorElement>(".map-atelier")!;
let atelier: import("./atelier/atelier").Atelier | null = null;
let atelierChargement: Promise<import("./atelier/atelier").Atelier> | null = null;

async function getAtelier() {
  if (atelier) return atelier;
  atelierChargement ??= import("./atelier/atelier")
    .then((m) => m.createAtelier(vueAtelier, { onPerimetre: appliquerPerimetre }))
    .catch((e: unknown) => {
      // Page ouverte avant une mise en ligne : l'ancien fichier de l'atelier
      // n'existe plus sur le serveur (« Failed to fetch dynamically imported
      // module »). On recharge une fois la page pour prendre la nouvelle version.
      atelierChargement = null;
      const deja = sessionStorage.getItem("atelier:recharge");
      if (!deja) {
        sessionStorage.setItem("atelier:recharge", "1");
        location.reload();
      } else {
        sessionStorage.removeItem("atelier:recharge");
        vueAtelier.innerHTML = `<p class="error" style="margin:24px">L'atelier n'a pas pu se charger (${e instanceof Error ? e.message : "erreur réseau"}). Rechargez la page.</p>`;
      }
      throw e;
    });
  atelier = await atelierChargement;
  sessionStorage.removeItem("atelier:recharge");
  return atelier;
}

async function router(): Promise<void> {
  const vue = location.hash === "#atelier" ? "atelier" : "diagnostic";
  vueDiagnostic.hidden = vue === "atelier";
  vueAtelier.hidden = vue !== "atelier";
  document.body.dataset.vue = vue;
  document.querySelectorAll<HTMLAnchorElement>(".tabs .tab").forEach((t) => {
    if (t.dataset.vue === vue) t.setAttribute("aria-current", "page");
    else t.removeAttribute("aria-current");
  });
  if (vue === "atelier") {
    const a = await getAtelier();
    a.resize();
    if (currentCtx) await a.setSite(currentCtx);
  } else {
    getMapElement()?.dispatchEvent(new Event("resize"));
    window.dispatchEvent(new Event("resize"));
  }
}
window.addEventListener("hashchange", () => void router());

// --- Autocomplétion de l'adresse ---------------------------------------------
const addressAutocomplete = attachAddressAutocomplete(input, {
  // Oriente les suggestions vers le dernier site analysé.
  near: () => (currentCtx ? { lat: currentCtx.lat, lon: currentCtx.lon } : null),
});

// --- Périmètre : préréglages + distance libre ----------------------------------
// Changer de périmètre ne relance que les modules "quartier".
const radius = attachRadiusControl(document.getElementById("radius-control")!, async (meters) => {
  if (!currentCtx) return; // pas de site chargé, rien à recalculer
  currentCtx = { ...currentCtx, radiusM: meters };
  updateAnalysisCircle(currentCtx);
  if (atelier) void atelier.setSite(currentCtx);
  updateSiteInfo(currentCtx);
  await runModules(currentCtx, (m) => m.scope === "quartier");
  refreshSynthese();
});

// --- Périmètre de projet -------------------------------------------------------
// Les parcelles choisies forment le périmètre : les chiffres « du terrain » s'y
// calculent, et le rayon d'analyse se recentre sur son centre. Retenu par
// adresse dans le navigateur.

/** Contexte avec (ou sans) périmètre : le point d'analyse suit son centre. */
function avecPerimetre(ctx: SiteContext, p: Perimetre | null): SiteContext {
  const c = p ? p.centre : ctx.pointAdresse;
  return { ...ctx, perimetre: p, lat: c.lat, lon: c.lon };
}

function afficherPerimetre(ctx: SiteContext): void {
  moveSiteMarker(ctx.lat, ctx.lon);
  updateAnalysisCircle(ctx);
  updatePerimetreLayer(ctx.perimetre?.contour ?? null, ctx.perimetre ? `Périmètre de projet · ${resumePerimetre(ctx.perimetre)}` : undefined);
  panneauPerimetre.setSite(ctx);
}

/** Applique un périmètre (choisi sous la carte du diagnostic ou dans l'atelier) et relance les modules liés à l'emprise. */
async function appliquerPerimetre(p: Perimetre | null): Promise<void> {
  if (!currentCtx) return;
  memoriser(currentCtx.pointAdresse.lat + "," + currentCtx.pointAdresse.lon, p);
  currentCtx = avecPerimetre(currentCtx, p);
  afficherPerimetre(currentCtx);
  if (atelier) void atelier.setSite(currentCtx);
  updateSiteInfo(currentCtx);
  // Climat, vent et eau (données de grille ou à 15 km) ne bougent pas pour
  // quelques dizaines de mètres : seuls les modules liés à l'emprise sont relancés.
  await runModules(currentCtx, (m) => m.scope === "quartier" || m.id === "reglementaire");
  refreshSynthese();
}

const panneauPerimetre = attachPerimetrePanel(
  document.getElementById("perimetre-panel")!,
  { setSelection: setSelectionParcelles, afficherSelection, cadrer: cadrerPerimetre },
  appliquerPerimetre,
);

// --- Recherche ---------------------------------------------------------------
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const query = input.value.trim();
  if (!query) return;
  const preset = addressAutocomplete.getSelection();
  addressAutocomplete.close();
  await analyze(query, preset);
});

/** Lance un diagnostic complet : adresse saisie, suggestion choisie ou point placé. */
async function analyze(query: string, preset: GeocodeResult | null): Promise<void> {
  hideMoveBar();
  modulesEl.innerHTML = "";
  moduleBodies.clear();
  modulesToolbar.hidden = true;
  modulesEl.insertAdjacentHTML("beforeend", `<p class="placeholder">Géocodage…</p>`);
  exportBtn.disabled = true;
  syntheseEl.hidden = true;
  clearResults();

  const radiusM = radius.getMeters();
  let ctx: SiteContext | null;
  try {
    ctx = await buildSiteContext(query, radiusM, preset);
  } catch {
    // Panne du géocodeur (504 de la Géoplateforme observés le 11/11/2026) :
    // on le dit, au lieu d'un écran qui ne réagit pas.
    modulesEl.innerHTML = `<p class="error">Les services d'adresses (IGN, puis OpenStreetMap en
      secours) ne répondent pas pour le moment. Réessayez dans quelques minutes — l'adresse
      n'est pas en cause.</p>`;
    return;
  }
  if (!ctx) {
    modulesEl.innerHTML = `<p class="error">Adresse introuvable. Vérifiez l'orthographe ou ajoutez la commune.</p>`;
    return;
  }
  // Périmètre retenu pour ce point lors d'une visite précédente.
  const retenu = relire(ctx.pointAdresse.lat + "," + ctx.pointAdresse.lon);
  if (retenu) ctx = avecPerimetre(ctx, retenu);
  currentCtx = ctx;

  focusSite(ctx); // dessine aussi le cercle de rayon
  afficherPerimetre(ctx);
  if (ctx.perimetre) cadrerPerimetre(ctx.perimetre.contour);
  lienAtelier.hidden = false;
  if (atelier) void atelier.setSite(ctx);
  siteInfoEl.hidden = false;
  updateSiteInfo(ctx);

  modulesEl.innerHTML = "";
  await runModules(ctx);
  refreshSynthese();
  exportBtn.disabled = false;
}

// --- Déplacement manuel du point d'analyse -----------------------------------
// Pour un lieu sans adresse proche (parc, friche, parcelle agricole…) ou un
// point précis : on fait glisser le repère, puis « Analyser ce point ».
const moveBar = document.createElement("div");
moveBar.className = "move-bar";
moveBar.hidden = true;
moveBar.innerHTML = `
  <span class="move-bar-text">Point déplacé</span>
  <button type="button" class="move-bar-go">Analyser ce point</button>
  <button type="button" class="move-bar-cancel">Annuler</button>`;
// Dans la barre de recherche, à droite du bouton « Analyser » : on voit la carte en entier pendant le déplacement.
form.appendChild(moveBar);
let pendingPoint: { lat: number; lon: number } | null = null;

function hideMoveBar(): void {
  moveBar.hidden = true;
  pendingPoint = null;
}

setMarkerMovedHandler((lat, lon) => {
  if (!currentCtx) return;
  const d = distanceMeters({ lat, lon }, { lat: currentCtx.lat, lon: currentCtx.lon });
  pendingPoint = { lat, lon };
  moveBar.querySelector(".move-bar-text")!.textContent = `Point déplacé de ${Math.round(d)} m`;
  moveBar.hidden = false;
});
moveBar.querySelector(".move-bar-cancel")!.addEventListener("click", () => {
  if (currentCtx) resetMarker(currentCtx.lat, currentCtx.lon);
  hideMoveBar();
});
moveBar.querySelector(".move-bar-go")!.addEventListener("click", async () => {
  if (!pendingPoint) return;
  const { lat, lon } = pendingPoint;
  const btn = moveBar.querySelector<HTMLButtonElement>(".move-bar-go")!;
  btn.disabled = true;
  btn.textContent = "Recherche de l'adresse proche…";
  const point = await manualPoint(lat, lon);
  btn.disabled = false;
  btn.textContent = "Analyser ce point";
  input.value = point.label;
  await analyze(point.label, point);
});

/** Recalcule et affiche la synthèse des enjeux à partir des résultats déjà
 * en registre — ne relance aucun fetch, pure lecture croisée. */
function refreshSynthese(): void {
  const result = synthesizeFromRegistry();
  renderSynthese(syntheseEl, result);
  syntheseEl.hidden = false;
}

function updateSiteInfo(ctx: SiteContext): void {
  const alt = ctx.altitude !== null ? `${ctx.altitude} m` : "n.d.";
  const rayon = ctx.radiusM !== null ? `rayon ${ctx.radiusM} m` : "échelle parcelle";
  const perimetre = ctx.perimetre ? `périmètre de projet : ${resumePerimetre(ctx.perimetre)} — ${rayon} autour de son centre` : rayon;
  const secours =
    ctx.geocodeSource === "osm"
      ? " — adresse localisée via OpenStreetMap (service d'adresses IGN indisponible) : vérifiez le repère"
      : "";
  siteInfoEl.textContent = `${ctx.label} — altitude ${alt} — ${perimetre}${secours}`;
  // Disponibilité du LiDAR HD, dite d'emblée : elle conditionne relief, canopée et volumes.
  const badge = document.createElement("span");
  badge.className = "lidar-badge";
  badge.textContent = "LiDAR HD : vérification…";
  siteInfoEl.append(" ", badge);
  void disponibiliteLidar(ctx.lat, ctx.lon, ctx.radiusM ?? 150).then((d) => {
    if (!badge.isConnected) return;
    badge.dataset.etat = d.etat;
    badge.textContent = `LiDAR HD : ${LIBELLE_DISPO_COURT[d.etat]}`;
    badge.title = texteDispoLidar(d);
  });
}

// --- Exécution des modules ---------------------------------------------------
/** Au-delà, le module affiche « délai dépassé » ; s'il aboutit plus tard, son
 * résultat remplace le message. Aucun module ne bloque plus les autres. */
const MODULE_TIMEOUT_MS = 180_000;
/** Identifiant de la dernière analyse lancée : une analyse dépassée n'écrit plus. */
let runId = 0;

type AnyMod = ReturnType<typeof getModules>[number];

async function runModules(
  ctx: SiteContext,
  filter: (m: AnyMod) => boolean = () => true,
): Promise<void> {
  const id = ++runId;
  const runs = getModules()
    .filter(filter)
    .map((mod) => runOneModule(mod, ctx, id));
  await Promise.all(runs);
}

/** Lance un module dans sa carte, en parallèle des autres, avec délai maximal. */
async function runOneModule(mod: AnyMod, ctx: SiteContext, id: number): Promise<void> {
  let body = moduleBodies.get(mod.id);
  if (!body) {
    body = createModuleCard(mod.id, mod.label);
    moduleBodies.set(mod.id, body);
  }
  const card = body.closest<HTMLElement>(".module-card")!;

  // Chaque exécution rend dans un emplacement neuf : si une analyse plus
  // récente le remplace, le rendu tardif de l'ancienne tombe hors de la page.
  const slot = document.createElement("div");
  body.replaceChildren(slot);
  const isCurrent = () => id === runId && slot.isConnected;

  let timedOut = false;
  setCardStatus(card, "loading");
  const done = runModule(mod, slot, ctx, {
    onLoading: () => {
      slot.innerHTML = `<p class="placeholder">Chargement…</p>`;
    },
    onError: (message) => {
      slot.innerHTML = `<p class="error">Erreur : ${message}</p>`;
    },
  }).then(() => {
    if (!isCurrent()) return;
    setCardStatus(card, slot.querySelector(".error") ? "warning" : "ok");
    // Un module arrivé après le délai met la synthèse à jour.
    if (timedOut) refreshSynthese();
  });

  const timeout = new Promise<"timeout">((r) => setTimeout(() => r("timeout"), MODULE_TIMEOUT_MS));
  const outcome = await Promise.race([done.then(() => "done" as const), timeout]);
  if (outcome === "timeout" && isCurrent()) {
    timedOut = true;
    slot.innerHTML = `
      <p class="error">Délai dépassé : une source n'a pas répondu en
      ${MODULE_TIMEOUT_MS / 60_000} minutes. Ce n'est pas une absence de donnée.
      Le résultat s'affichera ici s'il finit par arriver.</p>`;
    setCardStatus(card, "warning");
  }
  if (isCurrent() && card.dataset.status === "warning") addRetryButton(slot, mod, ctx);
}

function addRetryButton(slot: HTMLElement, mod: AnyMod, ctx: SiteContext): void {
  if (slot.querySelector(".module-retry")) return;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "module-retry";
  btn.textContent = "Réessayer ce module";
  btn.addEventListener("click", async () => {
    await runOneModule(mod, ctx, runId);
    refreshSynthese();
  });
  slot.appendChild(btn);
}

// --- Cartes de module dépliables ---------------------------------------------
type CardStatus = "loading" | "ok" | "warning";
const STATUS_TEXT: Record<CardStatus, string> = {
  loading: "Chargement…",
  ok: "",
  warning: "Données manquantes",
};

/** Crée une carte de module repliée ; renvoie son corps (où le module s'affiche). */
function createModuleCard(id: string, title: string): HTMLElement {
  const card = document.createElement("section");
  card.className = "module-card collapsed";
  const bodyId = `module-body-${id}`;
  card.innerHTML = `
    <h2 class="module-heading">
      <button type="button" class="module-toggle" aria-expanded="false" aria-controls="${bodyId}">
        ${moduleIcon(id)}
        <span class="module-title"></span>
        <span class="module-status" aria-live="polite"></span>
        <span class="module-chevron" aria-hidden="true"></span>
      </button>
    </h2>
    <div class="module-body" id="${bodyId}" hidden></div>`;
  card.querySelector(".module-title")!.textContent = title;
  card.querySelector(".module-toggle")!.addEventListener("click", () => {
    setCardOpen(card, card.classList.contains("collapsed"));
  });
  // La barre vit dans la colonne des modules (vidée à chaque recherche).
  if (!modulesToolbar.isConnected) modulesEl.prepend(modulesToolbar);
  modulesEl.appendChild(card);
  modulesToolbar.hidden = false;
  return card.querySelector<HTMLElement>(".module-body")!;
}

function setCardOpen(card: HTMLElement, open: boolean): void {
  card.classList.toggle("collapsed", !open);
  card.querySelector(".module-toggle")!.setAttribute("aria-expanded", String(open));
  card.querySelector<HTMLElement>(".module-body")!.hidden = !open;
}

function setCardStatus(card: HTMLElement, status: CardStatus): void {
  card.dataset.status = status;
  card.querySelector(".module-status")!.textContent = STATUS_TEXT[status];
}

// --- Tout déplier / tout replier ---------------------------------------------
const modulesToolbar = document.createElement("div");
modulesToolbar.className = "modules-toolbar";
modulesToolbar.hidden = true;
modulesToolbar.innerHTML = `
  <button type="button" data-open="true">Tout déplier</button>
  <button type="button" data-open="false">Tout replier</button>`;
modulesToolbar.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-open]");
  if (!btn) return;
  const open = btn.dataset.open === "true";
  modulesEl.querySelectorAll<HTMLElement>(".module-card").forEach((c) => setCardOpen(c, open));
});

// --- Export ------------------------------------------------------------------
exportBtn.addEventListener("click", async () => {
  if (!currentCtx) return;
  exportBtn.disabled = true;
  const libelle = exportBtn.innerHTML;
  exportBtn.textContent = "Génération…";
  try {
    const syntheseBlock = syntheseToExportBlock(synthesizeFromRegistry());
    const blocks = [syntheseBlock, ...collectExportBlocks(currentCtx)];
    await generateReport(blocks, currentCtx, getMapElement());
  } finally {
    exportBtn.innerHTML = libelle;
    exportBtn.disabled = false;
  }
});
