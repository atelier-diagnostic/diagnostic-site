// Contours fins des bâtiments extrudés, en 3D : arêtes du toit, du pied et des
// angles verticaux, en gris clair, pour lire les volumes (demande du 29/11).
// MapLibre ne trace pas d'arêtes sur ses extrusions : couche three.js dédiée,
// posée comme les volumes LiDAR (toit au sol du centre + hauteur, pied au plus
// bas des coins), et qui partage la profondeur des extrusions.

import * as THREE from "three";
import maplibregl from "maplibre-gl";

/** Gris clair des arêtes. */
export const COULEUR_CONTOUR_3D = 0xa6a6a6;

export interface BatimentContour {
  /** Contour extérieur [lon, lat] (non refermé ou refermé, indifférent). */
  ring: [number, number][];
  h: number;
}

export interface CoucheContours3D extends maplibregl.CustomLayerInterface {
  setBatiments(bats: BatimentContour[], lat0: number, lon0: number): void;
  setSol(sol: ((lon: number, lat: number) => number | null) | null): void;
  setOpacite(o: number): void;
}

export function creerCoucheContours3D(id: string): CoucheContours3D {
  let map: maplibregl.Map | null = null;
  let renderer: THREE.WebGLRenderer | null = null;
  const scene = new THREE.Scene();
  const camera = new THREE.Camera();
  const mat = new THREE.LineBasicMaterial({ color: COULEUR_CONTOUR_3D, transparent: true, opacity: 0.9, depthTest: true });
  mat.depthFunc = THREE.LessEqualDepth;
  let lignes: THREE.LineSegments | null = null;
  let donnees: { bats: BatimentContour[]; lat0: number; lon0: number } | null = null;
  let sol: ((lon: number, lat: number) => number | null) | null = null;
  let origine = maplibregl.MercatorCoordinate.fromLngLat([0, 0], 0);
  let echelle = 1;

  function construire(): void {
    if (lignes) {
      scene.remove(lignes);
      lignes.geometry.dispose();
      lignes = null;
    }
    if (!donnees || !donnees.bats.length) return;
    const { bats, lat0, lon0 } = donnees;
    origine = maplibregl.MercatorCoordinate.fromLngLat([lon0, lat0], 0);
    echelle = origine.meterInMercatorCoordinateUnits();
    const mLat = 110_540, mLon = 111_320 * Math.cos((lat0 * Math.PI) / 180);
    const pos: number[] = [];
    for (const b of bats) {
      let ring = b.ring;
      if (ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]) ring = ring.slice(0, -1);
      if (ring.length < 3) continue;
      let pied = 0, toit = b.h;
      if (sol) {
        let lo0 = Infinity, lo1 = -Infinity, la0 = Infinity, la1 = -Infinity;
        for (const [lo, la] of ring) {
          lo0 = Math.min(lo0, lo); lo1 = Math.max(lo1, lo);
          la0 = Math.min(la0, la); la1 = Math.max(la1, la);
        }
        const centre = sol((lo0 + lo1) / 2, (la0 + la1) / 2) ?? 0;
        const coins = [sol(lo0, la0), sol(lo1, la0), sol(lo0, la1), sol(lo1, la1)].map((v) => v ?? centre);
        pied = Math.min(centre, ...coins) - 0.3;
        toit = centre + b.h;
      }
      // Toit très légèrement relevé : l'arête reste devant la face du toit.
      const haut = toit + 0.06;
      // Repère local : x vers l'est, y vers le haut, z vers le sud (comme bati3d).
      const pts = ring.map(([lo, la]) => [(lo - lon0) * mLon, -(la - lat0) * mLat] as [number, number]);
      for (let k = 0; k < pts.length; k++) {
        const [x1, z1] = pts[k], [x2, z2] = pts[(k + 1) % pts.length];
        pos.push(x1, haut, z1, x2, haut, z2); // arête du toit
        pos.push(x1, pied, z1, x2, pied, z2); // pied du mur (souvent caché, utile sur relief)
        pos.push(x1, pied, z1, x1, haut, z1); // angle vertical
      }
    }
    if (!pos.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    lignes = new THREE.LineSegments(geo, mat);
    lignes.frustumCulled = false;
    scene.add(lignes);
  }

  return {
    id,
    type: "custom",
    renderingMode: "3d",
    onAdd(m, gl) {
      map = m;
      renderer = new THREE.WebGLRenderer({ canvas: m.getCanvas(), context: gl as WebGLRenderingContext, antialias: true });
      renderer.autoClear = false;
      construire();
    },
    render(_gl, args) {
      if (!renderer || !lignes) return;
      const modele = new THREE.Matrix4()
        .makeTranslation(origine.x, origine.y, origine.z)
        .scale(new THREE.Vector3(echelle, -echelle, echelle))
        .multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2));
      camera.projectionMatrix = new THREE.Matrix4().fromArray(args.defaultProjectionData.mainMatrix as unknown as number[]).multiply(modele);
      renderer.resetState();
      const glc = renderer.getContext();
      renderer.setViewport(0, 0, glc.drawingBufferWidth, glc.drawingBufferHeight);
      renderer.render(scene, camera);
    },
    onRemove() {
      lignes?.geometry.dispose();
      renderer?.dispose();
      renderer = null;
    },
    setBatiments(bats, lat0, lon0) {
      donnees = { bats, lat0, lon0 };
      construire();
      map?.triggerRepaint();
    },
    setSol(f) {
      sol = f;
      construire();
      map?.triggerRepaint();
    },
    setOpacite(o) {
      mat.opacity = 0.9 * o;
      mat.needsUpdate = true;
      map?.triggerRepaint();
    },
  };
}
