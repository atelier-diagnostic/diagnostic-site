// Configs Chart.js partagées écran/export.
import type { ChartConfiguration } from "chart.js";
import type { SoleilResult } from "./compute";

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
