// Repère local des couches three.js (bâti LiDAR, arêtes, arbres, canopée,
// coupe) : mètres à la latitude d'origine, x vers l'est, z vers le sud,
// calculés dans la projection de Mercator de la carte.
//
// Correctif du 29/11 : l'ancienne conversion linéaire (110 540 m par degré
// de latitude) ignorait l'étirement de Mercator vers le nord : les volumes
// three.js glissaient d'environ 0,7 % de leur distance au site (≈ 2 m à
// 300 m) par rapport aux extrusions et au fond de carte.

const yMerc = (lat: number) => (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))) / 360;

export interface ProjectionLocale {
  x(lon: number): number;
  z(lat: number): number;
}

/** Mètres locaux autour de (lat0, lon0), cohérents avec MercatorCoordinate et meterInMercatorCoordinateUnits. */
export function projectionLocale(lat0: number, lon0: number): ProjectionLocale {
  const ox = (lon0 + 180) / 360;
  const oy = yMerc(lat0);
  // Unités Mercator (0-1) par mètre à la latitude d'origine.
  const e = 1 / (40075016.68557849 * Math.cos((lat0 * Math.PI) / 180));
  return {
    x: (lon) => ((lon + 180) / 360 - ox) / e,
    z: (lat) => (yMerc(lat) - oy) / e,
  };
}
