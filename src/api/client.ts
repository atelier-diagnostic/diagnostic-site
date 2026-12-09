// ---------------------------------------------------------------------------
// Couche d'accès aux API, centralisée.
//   - cache (IndexedDB) transparent, clé stable
//   - retry avec backoff
//   - timeout
//   - normalisation des erreurs (ApiError)
// TOUT appel réseau des modules passe par ici.
// ---------------------------------------------------------------------------

import { cacheGet, cacheSet } from "./cache";
import { OVERPASS, OVERPASS_MIRRORS } from "./endpoints";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly url?: string,
    /** Motif renvoyé par le serveur (Open-Meteo : « Minutely API request limit exceeded… »). */
    readonly raison?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface FetchJsonOptions {
  /** Sous-clé pour rendre la clé de cache lisible/unique (ex. "open-meteo:normales"). */
  cacheKey: string;
  /** Durée de vie du cache. Défaut : 30 jours (données ~stables). */
  ttlMs?: number;
  /** Nombre de tentatives (défaut 3). */
  retries?: number;
  /** Timeout par tentative en ms (défaut 20 s). */
  timeoutMs?: number;
  /** Forcer le rechargement en ignorant le cache. */
  bypassCache?: boolean;
}

const DEFAULT_TTL = 30 * 24 * 60 * 60 * 1000; // 30 jours

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function once<T>(url: string, timeoutMs: number, outer?: AbortSignal, recharger = false): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onOuterAbort = () => ctrl.abort();
  outer?.addEventListener("abort", onOuterAbort);
  try {
    // « reload » : contourner le cache HTTP du navigateur, qui garde parfois
    // une réponse d'erreur de l'IGN (400 de surcharge) et la resservirait.
    const res = await fetch(url, { signal: ctrl.signal, cache: recharger ? "reload" : "default" });
    if (!res.ok) {
      // Le WFS de la Géoplateforme répond 400 quand sa base est saturée
      // (« Unable to obtain connection ») : c'est une surcharge passagère,
      // traitée comme un 503 pour être retentée.
      if (res.status === 400 && /data\.geopf\.fr\/wfs/.test(url)) {
        const texte = await res.text().catch(() => "");
        if (/obtain connection|Timeout waiting/i.test(texte)) throw new ApiError(`IGN saturé sur ${url}`, 503, url);
      }
      if (res.status === 429) {
        const texte = await res.text().catch(() => "");
        let raison = texte;
        try {
          raison = (JSON.parse(texte) as { reason?: string }).reason ?? texte;
        } catch { /* corps non JSON */ }
        throw new ApiError(`HTTP 429 sur ${url}`, 429, url, raison.slice(0, 200));
      }
      throw new ApiError(`HTTP ${res.status} sur ${url}`, res.status, url);
    }
    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new ApiError(`Échec réseau : ${msg}`, undefined, url);
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", onOuterAbort);
  }
}

/** GET JSON avec cache + retry. Le point d'entrée unique pour les modules. */
export async function fetchJson<T>(url: string, opts: FetchJsonOptions): Promise<T> {
  const key = `${opts.cacheKey}|${url}`;
  const ttl = opts.ttlMs ?? DEFAULT_TTL;

  if (!opts.bypassCache) {
    const cached = await cacheGet<T>(key);
    if (cached !== null) return cached;
  }

  const retries = opts.retries ?? 3;
  const timeoutMs = opts.timeoutMs ?? 20_000;

  // Overpass : serveurs publics lents et saturés (36 s pour une petite requête
  // sur overpass-api.de le 11/11/2026). On interroge en parallèle le serveur
  // principal et le miroir, on garde la première réponse valide et on annule
  // l'autre. Deux requêtes Overpass au plus en même temps.
  if (url.startsWith(OVERPASS)) {
    const query = url.slice(OVERPASS.length);
    const data = await overpassLimit(() => raceOverpass<T>(query));
    await cacheSet(key, data, ttl);
    return data;
  }

  // Open-Meteo limite le volume par minute : après un 429, on attend assez
  // longtemps pour que la minute suivante soit libre (requêtes climat lourdes).
  const isOpenMeteo = /^https:\/\/[a-z-]+\.open-meteo\.com\//.test(url);
  const isClimateApi = url.startsWith("https://climate-api.open-meteo.com/");
  // Requête identique déjà en cours (deux modules, deux onglets de l'atelier) : on la partage.
  const enCours = isOpenMeteo ? openMeteoEnCours.get(url) : undefined;
  if (enCours) return enCours as Promise<T>;
  const data = isOpenMeteo
    ? await partager(url, () => openMeteoLimit(() => withOpenMeteo<T>(url, timeoutMs, isClimateApi)))
    : await withRetries<T>(url, retries, timeoutMs);
  await cacheSet(key, data, ttl);
  return data;
}

// --- Open-Meteo ---------------------------------------------------------------
// Le service gratuit compte un « poids » par requête (années × variables) avec des
// plafonds par minute, par heure et par jour. Après un refus à la minute, il faut
// attendre la minute suivante : on met toute la file en pause ~1 min puis on
// retente. Un refus horaire ou journalier ne se résorbe pas en retentant : on
// l'annonce clairement, et les requêtes suivantes échouent tout de suite.
const openMeteoEnCours = new Map<string, Promise<unknown>>();

// Cache partagé (Worker Cloudflare, voir worker/cache-meteo.js) : adresse réglée
// une fois par appareil. Injoignable : on repasse en direct pour la session.
const CLE_CACHE_METEO = "diagnostic:cache-meteo";
let cacheMeteoHorsService = false;

export function adresseCacheMeteo(): string | null {
  try {
    const v = localStorage.getItem(CLE_CACHE_METEO)?.trim();
    return v ? v.replace(/\/+$/, "") : null;
  } catch {
    return null;
  }
}

export function reglerCacheMeteo(adresse: string | null): void {
  try {
    if (adresse?.trim()) localStorage.setItem(CLE_CACHE_METEO, adresse.trim());
    else localStorage.removeItem(CLE_CACHE_METEO);
  } catch { /* stockage indisponible */ }
  cacheMeteoHorsService = false;
}
let openMeteoBloqueJusqua = 0;
let openMeteoMotif = "";

async function partager<T>(url: string, f: () => Promise<T>): Promise<T> {
  const p = f();
  openMeteoEnCours.set(url, p);
  try {
    return await p;
  } finally {
    openMeteoEnCours.delete(url);
  }
}

async function withOpenMeteo<T>(url: string, timeoutMs: number, lourd: boolean): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 5; attempt++) {
    const base = cacheMeteoHorsService ? null : adresseCacheMeteo();
    const via = base ? `${base}/?url=${encodeURIComponent(url)}` : url;
    // Quota épuisé : on ne tente plus qu'au cache partagé, qui peut avoir la série en stock.
    if (!base && Date.now() < openMeteoBloqueJusqua) throw quotaOpenMeteo(url);
    try {
      return await once<T>(via, timeoutMs, undefined, attempt > 1);
    } catch (err) {
      lastErr = err;
      // Le cache lui-même ne répond pas (réseau, erreur du Worker) : direct pour la session.
      const status = err instanceof ApiError ? err.status : undefined;
      if (base && (!status || status >= 500 || status === 403 || status === 404 || status === 405)) {
        cacheMeteoHorsService = true;
        console.warn("Cache météo partagé injoignable, appels directs à Open-Meteo", err);
        continue;
      }
      if (!(err instanceof ApiError)) {
        if (attempt < 3) { await sleep(800 * attempt); continue; }
        break;
      }
      if (err.status === 429) {
        const motif = err.raison ?? "";
        if (/hourly|daily|monthly/i.test(motif)) {
          const heure = /hourly/i.test(motif);
          openMeteoBloqueJusqua = Date.now() + (heure ? 60 : 6 * 60) * 60_000;
          openMeteoMotif = heure ? "horaire" : "journalier";
          throw quotaOpenMeteo(url);
        }
        // Plafond à la minute (ou motif inconnu) : on laisse passer la minute.
        if (attempt < 5) { await sleep((lourd ? 65_000 : 61_000) + Math.random() * 2000); continue; }
        break;
      }
      if (err.status && err.status < 500) break;
      if (attempt < 3) { await sleep(800 * attempt); continue; }
      break;
    }
  }
  throw toApiError(lastErr, url);
}

function quotaOpenMeteo(url: string): ApiError {
  const reprise = new Date(openMeteoBloqueJusqua).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  return new ApiError(
    `Quota ${openMeteoMotif} gratuit d'Open-Meteo atteint : réessayer après ${reprise}. Les données déjà chargées restent en cache.`,
    429,
    url,
  );
}

/** `backoff429Ms` : attente de base après un refus « trop de requêtes ». */
async function withRetries<T>(
  url: string,
  retries: number,
  timeoutMs: number,
  backoff429Ms = 3000,
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      return await once<T>(url, timeoutMs, undefined, attempt > 1);
    } catch (err) {
      lastErr = err;
      // On ne retente pas les erreurs client 4xx (sauf 429).
      if (err instanceof ApiError && err.status && err.status < 500 && err.status !== 429) {
        break;
      }
      // 429 = serveur saturé : on patiente davantage avant de retenter.
      const is429 = err instanceof ApiError && err.status === 429;
      if (attempt < retries) await sleep((is429 ? backoff429Ms : 500) * attempt);
    }
  }
  throw toApiError(lastErr, url);
}

function toApiError(err: unknown, url: string): ApiError {
  return err instanceof ApiError
    ? err
    : new ApiError("Échec après plusieurs tentatives", undefined, url);
}

// --- Overpass -----------------------------------------------------------------
const OVERPASS_TIMEOUT_MS = 60_000;
/** Un serveur qui vient d'échouer est mis de côté quelques minutes. */
const OVERPASS_COOLDOWN_MS = 2 * 60_000;
const OVERPASS_SECOND_ROUND_DELAY_MS = 5_000;
const overpassDownUntil = new Map<string, number>();

async function raceOverpass<T>(query: string): Promise<T> {
  // Deux tours : une saturation passagère (429/504) se résorbe souvent en
  // quelques secondes. Au second tour, tous les serveurs sont retentés.
  try {
    return await raceOverpassOnce<T>(query, false);
  } catch {
    await sleep(OVERPASS_SECOND_ROUND_DELAY_MS);
    return raceOverpassOnce<T>(query, true);
  }
}

async function raceOverpassOnce<T>(query: string, ignoreCooldown: boolean): Promise<T> {
  const all = [OVERPASS, ...OVERPASS_MIRRORS];
  const now = Date.now();
  let servers = ignoreCooldown ? all : all.filter((s) => (overpassDownUntil.get(s) ?? 0) <= now);
  if (servers.length === 0) servers = all;

  const ctrl = new AbortController();
  try {
    return await Promise.any(
      servers.map(async (server) => {
        try {
          return await once<T>(server + query, OVERPASS_TIMEOUT_MS, ctrl.signal);
        } catch (err) {
          // 429 = simplement occupé : on ne met pas le serveur de côté.
          const busy = err instanceof ApiError && err.status === 429;
          if (!ctrl.signal.aborted && !busy) {
            overpassDownUntil.set(server, Date.now() + OVERPASS_COOLDOWN_MS);
          }
          throw err;
        }
      }),
    );
  } catch (err) {
    const first = err instanceof AggregateError ? err.errors[0] : err;
    throw toApiError(first, OVERPASS + query);
  } finally {
    ctrl.abort(); // annule la requête perdante
  }
}

/** Limiteur de requêtes simultanées (le créneau est transmis à la suivante). */
function createLimiter(max: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async function limit<T>(task: () => Promise<T>): Promise<T> {
    if (active >= max) await new Promise<void>((resolve) => waiting.push(resolve));
    else active++;
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

/** Deux requêtes Overpass au plus en même temps (limite du serveur public). */
const overpassLimit = createLimiter(2);
/** Open-Meteo pondère les requêtes longues (10 à 30 ans de données) et répond
 * 429 quand Climat, Vent et Eau l'appellent ensemble : une requête à la fois. */
const openMeteoLimit = createLimiter(1);

/**
 * Coordonnées d'une requête météo, ramenées sur une grille de 0,02° (~2 km).
 * Les données Open-Meteo (ERA5, ERA5-Land, modèles climatiques) ont une maille
 * de 9 à 50 km : deux adresses voisines donnent la même série, et partager le
 * cache épargne le quota gratuit, vite épuisé par les longues séries.
 */
export function coordMeteo(v: number): number {
  return Math.round(v * 50) / 50;
}

/** Arrondit les coordonnées pour stabiliser les clés de cache (~110 m). */
export function roundCoord(v: number, decimals = 3): number {
  const f = 10 ** decimals;
  return Math.round(v * f) / f;
}
