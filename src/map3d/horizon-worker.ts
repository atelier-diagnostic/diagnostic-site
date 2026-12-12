// Calcul des horizons du relief hors du fil principal (quelques secondes).
import { calculerHorizons, type GrilleAlt, type HorizonGrille } from "./horizon-relief";

export interface HorizonRequest {
  id: number;
  fine: GrilleAlt;
  large: GrilleAlt;
  n: number;
  pas: number;
}
export type HorizonResponse = { id: number; progres: number } | { id: number; horizon: HorizonGrille };

self.onmessage = (e: MessageEvent<HorizonRequest>) => {
  const { id, fine, large, n, pas } = e.data;
  const horizon = calculerHorizons(fine, large, n, pas, (f) => (self as unknown as Worker).postMessage({ id, progres: f } satisfies HorizonResponse));
  (self as unknown as Worker).postMessage({ id, horizon } satisfies HorizonResponse, [horizon.h.buffer]);
};
