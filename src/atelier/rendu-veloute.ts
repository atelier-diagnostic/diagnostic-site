// Rendu « velouté » de la vue Maquette : la scène est rendue dans une cible hors écran,
// puis une passe plein écran ajoute un flou de profondeur de champ (net au point visé,
// au centre de l'image), adoucit les contrastes et pose un léger grain de papier.
// La transparence est conservée pour laisser voir le fond papier.
import * as THREE from "three";

const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D tCouleur;
uniform sampler2D tProfondeur;
uniform vec2 resolution;
uniform float proche;
uniform float loin;
uniform bool perspective;
uniform float flou;      // rayon maximal du flou, en pixels
uniform float plage;     // écart de profondeur (m) au-delà duquel le flou est maximal
uniform float exposition;
uniform float douceur;   // 0 → contrastes d'origine, 1 → très adoucis
uniform float grain;
uniform float graine;
varying vec2 vUv;

float profondeur(vec2 uv) {
  float d = texture2D(tProfondeur, uv).x;
  if (perspective) {
    float z = d * 2.0 - 1.0;
    return (2.0 * proche * loin) / (loin + proche - z * (loin - proche));
  }
  return proche + d * (loin - proche);
}
float bruit(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233)) + graine) * 43758.5453); }
vec3 versSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}

void main() {
  float focale = profondeur(vec2(0.5, 0.5));
  float ici = profondeur(vUv);
  float coc = clamp(abs(ici - focale) / plage, 0.0, 1.0);
  float r = flou * coc;
  vec4 somme = texture2D(tCouleur, vUv);
  float poids = 1.0;
  if (r > 0.35) {
    // Disque de 24 échantillons répartis selon l'angle d'or.
    for (int i = 1; i < 24; i++) {
      float fi = float(i);
      float a = fi * 2.39996323;
      vec2 o = vec2(cos(a), sin(a)) * sqrt(fi / 23.0) * r / resolution;
      vec2 uv2 = vUv + o;
      // Un point net du premier plan ne bave pas sur l'arrière-plan flou, et inversement.
      float c2 = clamp(abs(profondeur(uv2) - focale) / plage, 0.0, 1.0);
      float w = max(0.15, c2);
      somme += texture2D(tCouleur, uv2) * w;
      poids += w;
    }
  }
  vec4 col = somme / poids; // couleurs prémultipliées par l'opacité
  float a = col.a;
  vec3 c = a > 0.0001 ? col.rgb / a : vec3(0.0);
  c *= exposition;
  c = versSrgb(c);
  // Velours : on relève un peu les ombres, on désature légèrement, on tasse les blancs.
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  c = mix(c, vec3(l), 0.10 * douceur);
  c = mix(c, 0.055 + c * 0.9, douceur);
  c += (bruit(gl_FragCoord.xy) - 0.5) * grain;
  gl_FragColor = vec4(clamp(c, 0.0, 1.0) * a, a);
}`;

export class RenduVeloute {
  private cible: THREE.WebGLRenderTarget;
  private quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private sceneQuad = new THREE.Scene();
  private camQuad = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  flou = 0.5; // 0 à 1
  douceur = 1;

  constructor(private renderer: THREE.WebGLRenderer) {
    this.cible = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      samples: 4,
      depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType),
    });
    this.quad = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT,
        uniforms: {
          tCouleur: { value: this.cible.texture },
          tProfondeur: { value: this.cible.depthTexture },
          resolution: { value: new THREE.Vector2(1, 1) },
          proche: { value: 1 },
          loin: { value: 100 },
          perspective: { value: true },
          flou: { value: 0 },
          plage: { value: 100 },
          exposition: { value: 1 },
          douceur: { value: 1 },
          grain: { value: 0.025 },
          graine: { value: 0 },
        },
        depthTest: false,
        depthWrite: false,
        blending: THREE.NoBlending,
      }),
    );
    this.quad.frustumCulled = false;
    this.sceneQuad.add(this.quad);
  }

  /** Taille en pixels réels du tampon (largeur × ratio). */
  setSize(w: number, h: number): void {
    this.cible.setSize(w, h);
    (this.quad.material.uniforms.resolution.value as THREE.Vector2).set(w, h);
  }

  /** plage : écart de profondeur (m) pour le flou maximal ; echelle : ratio de pixels (export). */
  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera | THREE.OrthographicCamera, plage: number, echelle = 1): void {
    const u = this.quad.material.uniforms;
    const r = this.renderer;
    const cc = r.getClearColor(new THREE.Color());
    const ca = r.getClearAlpha();
    r.setClearColor(0x000000, 0);
    r.setRenderTarget(this.cible);
    r.clear();
    r.render(scene, camera);
    r.setRenderTarget(null);
    r.setClearColor(cc, ca);
    u.proche.value = camera.near;
    u.loin.value = camera.far;
    u.perspective.value = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
    u.flou.value = this.flou * 7 * echelle * r.getPixelRatio();
    u.plage.value = plage;
    u.exposition.value = r.toneMappingExposure;
    u.douceur.value = this.douceur;
    u.grain.value = 0.022;
    u.graine.value = 0; // grain fixe : il ne « fourmille » pas pendant la rotation
    r.render(this.sceneQuad, this.camQuad);
  }

  dispose(): void {
    this.cible.dispose();
    this.quad.geometry.dispose();
    this.quad.material.dispose();
  }
}
