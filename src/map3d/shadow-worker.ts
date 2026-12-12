// Calcul des ombres hors du fil principal : le curseur d'heure reste fluide,
// même sur téléphone. Les bâtiments sont transmis une fois par site ; chaque
// demande ne porte ensuite que la position du soleil.

import { computeShadows, type ShadowBuilding, type ShadowResult } from "./shadows";
import type { HorizonGrille } from "./horizon-relief";
import { calculerEnsoleillement, type CanopeeGrille, type CarteEnsoleillement, type PasSoleil, type TransmissionArbres } from "./ensoleillement";

export type ShadowRequest =
  | { kind: "buildings"; buildings: ShadowBuilding[]; lat0: number; lon0: number }
  | { kind: "compute"; id: number; elevationDeg: number; azimuthDeg: number }
  | { kind: "canopee"; canopee: CanopeeGrille | null; lat0: number; lon0: number }
  | { kind: "relief"; horizon: HorizonGrille | null; lat0: number; lon0: number }
  | { kind: "cumul"; id: number; rayonM: number; pas: PasSoleil[]; transmission: TransmissionArbres | null; relief: boolean };

export type ShadowResponse = { id: number; result: ShadowResult } | { id: number; cumul: CarteEnsoleillement };

let state: { buildings: ShadowBuilding[]; lat0: number; lon0: number } | null = null;
/** Canopée LiDAR du site (heures de soleil au sol seulement), avec son point de référence. */
let canopee: { grille: CanopeeGrille; lat0: number; lon0: number } | null = null;
/** Horizons du relief du site (heures de soleil au sol). */
let relief: { horizon: HorizonGrille; lat0: number; lon0: number } | null = null;

self.onmessage = (e: MessageEvent<ShadowRequest>) => {
  const msg = e.data;
  if (msg.kind === "buildings") {
    state = { buildings: msg.buildings, lat0: msg.lat0, lon0: msg.lon0 };
    return;
  }
  if (msg.kind === "relief") {
    relief = msg.horizon ? { horizon: msg.horizon, lat0: msg.lat0, lon0: msg.lon0 } : null;
    return;
  }
  if (msg.kind === "canopee") {
    canopee = msg.canopee ? { grille: msg.canopee, lat0: msg.lat0, lon0: msg.lon0 } : null;
    return;
  }
  if (!state) return;
  if (msg.kind === "cumul") {
    // Canopée retenue seulement si elle est celle du site des bâtiments.
    const arbres =
      msg.transmission && canopee && canopee.lat0 === state.lat0 && canopee.lon0 === state.lon0
        ? { canopee: canopee.grille, transmission: msg.transmission }
        : null;
    const cumul = calculerEnsoleillement(state.buildings, state.lat0, state.lon0, msg.rayonM, msg.pas, 2, arbres,
      msg.relief && relief && relief.lat0 === state.lat0 && relief.lon0 === state.lon0 ? relief.horizon : null);
    (self as unknown as Worker).postMessage({ id: msg.id, cumul } satisfies ShadowResponse, [cumul.heures.buffer]);
    return;
  }
  const result = computeShadows(state.buildings, state.lat0, state.lon0, msg.elevationDeg, msg.azimuthDeg);
  (self as unknown as Worker).postMessage({ id: msg.id, result } satisfies ShadowResponse);
};
