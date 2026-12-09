// Réglage du cache météo partagé (Worker Cloudflare, voir worker/cache-meteo.js).
import { adresseCacheMeteo, reglerCacheMeteo } from "../api/client";

export function initCacheMeteo(btn: HTMLButtonElement | null): void {
  if (!btn) return;
  const maj = () => btn.classList.toggle("is-actif", !!adresseCacheMeteo());
  maj();
  btn.addEventListener("click", () => {
    const d = document.createElement("dialog");
    d.className = "cm-dialog";
    d.innerHTML = `
      <form method="dialog">
        <h2>Cache météo partagé</h2>
        <p>Les séries Open-Meteo (climat, vent, pluies) sont gardées sur votre Worker Cloudflare et resservies à tous les postes qui l'utilisent, sans consommer le quota gratuit. Sans adresse, le site interroge Open-Meteo directement.</p>
        <label>Adresse du Worker<input name="adresse" type="url" placeholder="https://cache-meteo.xxxx.workers.dev" autocomplete="off" /></label>
        <p class="cm-etat" aria-live="polite"></p>
        <div class="cm-actions">
          <button type="button" class="btn-secondary" data-cm="tester">Tester</button>
          <button type="button" class="btn-secondary" data-cm="retirer">Retirer</button>
          <button type="submit" class="btn-primary" value="ok">Enregistrer</button>
        </div>
      </form>`;
    document.body.appendChild(d);
    const champ = d.querySelector<HTMLInputElement>('[name="adresse"]')!;
    const etat = d.querySelector<HTMLElement>(".cm-etat")!;
    champ.value = adresseCacheMeteo() ?? "";
    const tester = async (): Promise<boolean> => {
      const a = champ.value.trim().replace(/\/+$/, "");
      if (!a) return (etat.textContent = "Aucune adresse."), false;
      etat.textContent = "Test en cours…";
      try {
        const r = await fetch(`${a}/`, { signal: AbortSignal.timeout(8000) });
        const j = (await r.json()) as { service?: string; stockage?: string };
        if (j.service !== "cache-meteo") throw new Error("réponse inattendue");
        const ok = j.stockage === "KV" || j.stockage === "R2";
        etat.textContent = ok ? `Cache joignable, stockage ${j.stockage}.` : "Worker joignable, mais aucun stockage relié (liaison KV ou R2 à ajouter).";
        return ok;
      } catch (e) {
        etat.textContent = `Injoignable : ${e instanceof Error ? e.message : String(e)}`;
        return false;
      }
    };
    d.querySelector('[data-cm="tester"]')!.addEventListener("click", () => void tester());
    d.querySelector('[data-cm="retirer"]')!.addEventListener("click", () => {
      reglerCacheMeteo(null);
      maj();
      d.close();
    });
    d.querySelector("form")!.addEventListener("submit", (ev) => {
      ev.preventDefault();
      void tester().then((ok) => {
        if (!ok && champ.value.trim()) return;
        reglerCacheMeteo(champ.value.trim() || null);
        maj();
        d.close();
      });
    });
    d.addEventListener("close", () => d.remove());
    d.showModal();
  });
}
