// Configs Chart.js partagées écran/export.
import type { ChartConfiguration } from "chart.js";
import type { SoleilResult } from "./compute";
import { azimuthDeg, elevationDeg } from "./solar-position";

const MOIS = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];

/** Diagramme de masques : silhouette du masque bâti + trajectoires solaires. */
export function masqueSolaireConfig(r: SoleilResult): ChartConfiguration {
  // Hémisphère sud : le soleil passe au Nord à midi. L'axe va alors de 180° (S) à 540° (S),
  // centré sur le Nord, pour que les trajectoires ne soient pas coupées en deux.
  const sud = (r.latDeg ?? 45) < 0;
  const debut = sud ? 180 : 0;
  const ax = (a: number) => ((((a - debut) % 360) + 360) % 360) + debut;

  // Marches de 10° : chaque secteur tracé de son bord gauche à son bord droit.
  const marches = (m: number[]) =>
    m
      .map((elev, i) => ({ x0: ax(i * 10), elev }))
      .sort((p, q) => p.x0 - q.x0)
      .flatMap(({ x0, elev }) => [{ x: x0, y: elev }, { x: x0 + 10, y: elev }]);

  // Une trajectoire qui franchit la couture de l'axe est coupée (point vide) au lieu
  // d'être reliée par un trait horizontal d'un bord à l'autre.
  const trajet = (pts: { azimuthDeg: number; elevationDeg: number }[]) => {
    const out: { x: number; y: number | null }[] = [];
    let prec: number | null = null;
    for (const p of pts) {
      const x = ax(p.azimuthDeg);
      if (prec !== null && Math.abs(x - prec) > 180) out.push({ x: (x + prec) / 2, y: null });
      out.push({ x, y: p.elevationDeg });
      prec = x;
    }
    return out;
  };

  const pathColors = ["#2980b9", "#f39c12", "#c0392b"];
  const pathDatasets = r.sunPaths.map((path, i) => ({
    label: path.label,
    data: trajet(path.points),
    spanGaps: false,
    borderColor: pathColors[i % pathColors.length],
    backgroundColor: "transparent",
    showLine: true,
    pointRadius: 0,
    borderWidth: 2,
  }));

  return {
    type: "line",
    data: {
      datasets: [
        ...(r.reliefMaskDeg
          ? [
              {
                label: "Relief (RGE ALTI, jusqu'à 30 km)",
                data: marches(r.reliefMaskDeg),
                borderColor: "rgba(122, 94, 58, 0.9)",
                backgroundColor: "rgba(166, 134, 92, 0.45)",
                fill: "origin" as const,
                pointRadius: 0,
                borderWidth: 1,
              },
            ]
          : []),
        {
          label: "Bâtiments",
          data: marches(r.batiMaskDeg),
          borderColor: "rgba(80, 80, 80, 0.7)",
          backgroundColor: "rgba(80, 80, 80, 0.3)",
          fill: "origin",
          pointRadius: 0,
          borderWidth: 1,
        },
        ...pathDatasets,
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      parsing: false,
      scales: {
        x: {
          type: "linear",
          min: debut,
          max: debut + 360,
          title: { display: true, text: sud ? "Azimut (° depuis le Nord, diagramme centré sur le Nord : hémisphère sud)" : "Azimut (° depuis le Nord)" },
          ticks: {
            stepSize: 45,
            callback: (v) => {
              const a = ((Number(v) % 360) + 360) % 360;
              const c: Record<number, string> = { 0: "N", 90: "E", 180: "S", 270: "O" };
              return c[a] ? `${a} ${c[a]}` : String(a);
            },
          },
        },
        y: {
          min: 0,
          max: 90,
          title: { display: true, text: "Élévation (°)" },
        },
      },
    },
  };
}

export function ensoleillementConfig(r: SoleilResult): ChartConfiguration {
  return {
    type: "bar",
    data: {
      labels: MOIS,
      datasets: [
        {
          label: "Théorique (sans masque)",
          data: r.monthlyTheoreticalHours,
          backgroundColor: "rgba(243, 156, 18, 0.35)",
        },
        {
          label: "Réel estimé (bâti et relief)",
          data: r.monthlyMaskedHours,
          backgroundColor: "rgba(243, 156, 18, 0.85)",
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: { y: { beginAtZero: true, title: { display: true, text: "h / jour" } } },
    },
  };
}

export function pvConfig(monthlyKwhPerKwc: number[]): ChartConfiguration {
  return {
    type: "bar",
    data: {
      labels: MOIS,
      datasets: [
        {
          label: "Production estimée (kWh / kWc)",
          data: monthlyKwhPerKwc,
          backgroundColor: "rgba(39, 174, 96, 0.7)",
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: { y: { beginAtZero: true, title: { display: true, text: "kWh/kWc" } } },
    },
  };
}

/**
 * Diagramme solaire circulaire (projection stéréographique, vue du ciel depuis le site) :
 * zénith au centre, horizon sur le cercle, Nord en haut. Les trajectoires y restent
 * continues quelle que soit la latitude (tropiques compris), et le masque bâti/relief
 * se lit comme une silhouette autour de l'horizon. Dessiné par un greffon Chart.js
 * pour servir à l'écran comme dans l'export PDF.
 */
export function diagrammePolaireConfig(r: SoleilResult): ChartConfiguration {
  const lat = r.latDeg ?? 45;
  const pathColors = ["#2980b9", "#f39c12", "#c0392b"];
  const RELIEF = { trait: "rgba(122, 94, 58, 0.9)", fond: "rgba(166, 134, 92, 0.55)" };
  const BATI = { trait: "rgba(80, 80, 80, 0.75)", fond: "rgba(80, 80, 80, 0.35)" };
  const rayon = (el: number) => Math.tan(((90 - Math.max(0, el)) * Math.PI) / 360); // 1 à l'horizon
  const RAD = Math.PI / 180;

  const greffon = {
    id: "diagrammePolaire",
    afterDraw(chart: { ctx: CanvasRenderingContext2D; chartArea: { left: number; right: number; top: number; bottom: number } }) {
      const { ctx, chartArea: a } = chart;
      const R = Math.min(a.right - a.left, a.bottom - a.top) / 2 - 18;
      if (R <= 20) return;
      const cx = (a.left + a.right) / 2;
      const cy = (a.top + a.bottom) / 2;
      const xy = (az: number, el: number): [number, number] => {
        const rr = rayon(el) * R;
        return [cx + rr * Math.sin(az * RAD), cy - rr * Math.cos(az * RAD)];
      };
      const encre = getComputedStyle(document.documentElement).getPropertyValue("--muted").trim() || "#6e6e73";
      ctx.save();
      ctx.font = "11px system-ui, -apple-system, sans-serif";

      // Masques : secteurs annulaires de l'horizon jusqu'à la hauteur masquée.
      const secteurs = (m: number[] | null, c: { trait: string; fond: string }) => {
        if (!m) return;
        m.forEach((el, i) => {
          if (el <= 0.2) return;
          const a0 = i * 10, a1 = i * 10 + 10;
          ctx.beginPath();
          for (let az = a0; az <= a1; az += 1) ctx.lineTo(...xy(az, 0));
          for (let az = a1; az >= a0; az -= 1) ctx.lineTo(...xy(az, el));
          ctx.closePath();
          ctx.fillStyle = c.fond;
          ctx.fill();
          ctx.strokeStyle = c.trait;
          ctx.lineWidth = 0.8;
          ctx.stroke();
        });
      };
      secteurs(r.reliefMaskDeg, RELIEF);
      secteurs(r.batiMaskDeg.map((b, i) => (r.reliefMaskDeg && b <= r.reliefMaskDeg[i] ? 0 : b)), BATI);

      // Grille : cercles de hauteur tous les 10°, rayons tous les 30°.
      ctx.strokeStyle = "rgba(128, 128, 128, 0.35)";
      ctx.lineWidth = 0.7;
      for (let el = 0; el < 90; el += 10) {
        ctx.beginPath();
        ctx.arc(cx, cy, rayon(el) * R, 0, Math.PI * 2);
        ctx.lineWidth = el === 0 ? 1.4 : 0.7;
        ctx.stroke();
      }
      ctx.lineWidth = 0.7;
      for (let az = 0; az < 360; az += 30) {
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(...xy(az, 0));
        ctx.stroke();
      }
      ctx.fillStyle = encre;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const cardinaux: Record<number, string> = { 0: "N", 90: "E", 180: "S", 270: "O" };
      for (let az = 0; az < 360; az += 30) {
        const [x, y] = xy(az, 0);
        const k = 1 + 11 / R;
        ctx.font = cardinaux[az] ? "bold 12px system-ui, -apple-system, sans-serif" : "10px system-ui, -apple-system, sans-serif";
        ctx.fillText(cardinaux[az] ?? `${az}°`, cx + (x - cx) * k, cy + (y - cy) * k);
      }
      ctx.font = "9px system-ui, -apple-system, sans-serif";
      for (let el = 20; el < 90; el += 20) ctx.fillText(`${el}°`, cx + 9, cy - rayon(el) * R + 6);

      // Lignes horaires (heure solaire), de solstice à solstice.
      const decls = Array.from({ length: 25 }, (_, i) => -23.44 + (i * 46.88) / 24);
      ctx.strokeStyle = "rgba(128, 128, 128, 0.55)";
      ctx.setLineDash([3, 3]);
      for (let h = 5; h <= 19; h++) {
        const ha = (h - 12) * 15;
        ctx.beginPath();
        let ouvert = false;
        let fin: [number, number] | null = null;
        for (const d of decls) {
          const el = elevationDeg(lat, d, ha);
          if (el <= 0) { ouvert = false; continue; }
          const p = xy(azimuthDeg(lat, d, ha, el), el);
          if (ouvert) ctx.lineTo(...p); else ctx.moveTo(...p);
          ouvert = true;
          fin = p;
        }
        ctx.stroke();
        if (fin) {
          ctx.setLineDash([]);
          ctx.fillText(`${h}h`, fin[0], fin[1] - 7);
          ctx.setLineDash([3, 3]);
        }
      }
      ctx.setLineDash([]);

      // Trajectoires des jours de référence.
      r.sunPaths.forEach((p, i) => {
        ctx.beginPath();
        p.points.forEach((pt, j) => (j ? ctx.lineTo(...xy(pt.azimuthDeg, pt.elevationDeg)) : ctx.moveTo(...xy(pt.azimuthDeg, pt.elevationDeg))));
        ctx.strokeStyle = pathColors[i % pathColors.length];
        ctx.lineWidth = 2;
        ctx.stroke();
      });
      ctx.restore();
    },
  };

  const entree = (label: string, trait: string, fond = "transparent") => ({ label, data: [], borderColor: trait, backgroundColor: fond, borderWidth: 2 });
  return {
    type: "scatter",
    data: {
      datasets: [
        ...(r.reliefMaskDeg ? [entree("Relief", RELIEF.trait, RELIEF.fond)] : []),
        entree("Bâtiments", BATI.trait, BATI.fond),
        ...r.sunPaths.map((p, i) => entree(p.label, pathColors[i % pathColors.length])),
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: { x: { display: false, min: -1, max: 1 }, y: { display: false, min: -1, max: 1 } },
      plugins: { legend: { position: "bottom" }, tooltip: { enabled: false } },
    },
    plugins: [greffon],
  } as ChartConfiguration;
}
