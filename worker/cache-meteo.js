// Cache partagé des séries Open-Meteo pour le diagnostic de site.
// Cloudflare Workers (offre gratuite) + stockage Workers KV ou R2.
//
// Le site appelle `https://<worker>/?url=<url Open-Meteo encodée>`.
//  - Déjà en stock : la réponse est servie depuis le stockage, sans toucher au quota Open-Meteo.
//  - Sinon : le Worker interroge Open-Meteo, garde la réponse (compressée) et la renvoie.
//  - Les erreurs (429…) sont renvoyées telles quelles, sans être stockées.
//
// Liaison de stockage à déclarer dans Cloudflare (Paramètres → Liaisons) :
//  - « KV » : un espace de noms Workers KV (sans carte bancaire, 1 Go gratuit) ;
//  - ou « R2 » : un compartiment R2 (10 Go gratuits).
// Si les deux existent, R2 est utilisé.
//
// Seuls les hôtes Open-Meteo sont acceptés : ce n'est pas un proxy ouvert.

const HOTE = /^([a-z-]+\.)?open-meteo\.com$/;
// Origines autorisées à appeler le cache depuis un navigateur.
const ORIGINES = [
  "https://atelier-diagnostic.github.io",
  "http://localhost:5173",
  "http://localhost:4173",
];
const VERSION = "v1";

function entetes(origine, extra = {}) {
  return {
    "Access-Control-Allow-Origin": ORIGINES.includes(origine) ? origine : ORIGINES[0],
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Expose-Headers": "X-Cache",
    Vary: "Origin",
    ...extra,
  };
}

async function cle(url) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url));
  return `${VERSION}/` + [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function compresser(texte) {
  const flux = new Blob([texte]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(flux).arrayBuffer();
}

async function decompresser(octets) {
  const flux = new Blob([octets]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(flux).text();
}

async function lire(env, k) {
  if (env.R2) {
    const o = await env.R2.get(k);
    return o ? o.arrayBuffer() : null;
  }
  if (env.KV) return env.KV.get(k, "arrayBuffer");
  return null;
}

async function ecrire(env, k, octets, url) {
  if (env.R2) return env.R2.put(k, octets, { customMetadata: { url: url.slice(0, 1000) } });
  if (env.KV) return env.KV.put(k, octets, { metadata: { url: url.slice(0, 500) } });
}

export default {
  async fetch(request, env, ctx) {
    const origine = request.headers.get("Origin") ?? "";
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: entetes(origine) });
    if (request.method !== "GET") return new Response("Méthode non permise", { status: 405, headers: entetes(origine) });

    const cible = new URL(request.url).searchParams.get("url");
    if (!cible) {
      // Page d'état, utile pour vérifier l'installation.
      const stockage = env.R2 ? "R2" : env.KV ? "KV" : "aucun (ajouter une liaison KV ou R2)";
      return new Response(JSON.stringify({ service: "cache-meteo", stockage }), {
        headers: entetes(origine, { "Content-Type": "application/json; charset=utf-8" }),
      });
    }
    let hote;
    try {
      hote = new URL(cible).hostname;
    } catch {
      return new Response("URL invalide", { status: 400, headers: entetes(origine) });
    }
    if (!HOTE.test(hote)) return new Response("Hôte non autorisé", { status: 403, headers: entetes(origine) });

    const k = await cle(cible);
    const stocke = await lire(env, k);
    if (stocke) {
      return new Response(await decompresser(stocke), {
        headers: entetes(origine, { "Content-Type": "application/json; charset=utf-8", "X-Cache": "HIT" }),
      });
    }

    const amont = await fetch(cible, { headers: { Accept: "application/json" } });
    const texte = await amont.text();
    if (amont.ok) {
      // Écriture en arrière-plan : la réponse part tout de suite.
      ctx.waitUntil(compresser(texte).then((o) => ecrire(env, k, o, cible)).catch(() => undefined));
    }
    return new Response(texte, {
      status: amont.status,
      headers: entetes(origine, {
        "Content-Type": amont.headers.get("Content-Type") ?? "application/json; charset=utf-8",
        "X-Cache": "MISS",
      }),
    });
  },
};
