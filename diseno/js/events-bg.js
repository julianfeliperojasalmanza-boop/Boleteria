/* Fondo ambiental WebGL de la vista de eventos (Three.js + shaders).
   Uso:  import { attachEventsBackground } from './js/events-bg.js';
         attachEventsBackground(document.getElementById('v-eventos'));
   Se monta cuando la vista está activa (.on) y libera la memoria GPU cuando se sale de ella.
   Paleta: luz #ffffff y #db0d15 con opacidades muy bajas sobre el fondo #191717 de la app. */
import * as THREE from 'three';

const reduced = matchMedia('(prefers-reduced-motion: reduce)');

const BG_VS = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
// Conos de luz volumétrica con niebla de ruido, barrido angular lento y halos en el plano inferior.
const BG_FS = `
precision highp float;
uniform float uTime; uniform vec2 uRes; varying vec2 vUv;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.0), f.x), f.y); }
float fbm(vec2 p){ float v = 0.0, a = 0.5; for (int i = 0; i < 4; i++){ v += a * noise(p); p *= 2.03; a *= 0.5; } return v; }
float cone(vec2 p, vec2 src, float ang, float width){
  vec2 d = p - src; float len = length(d);
  float a = atan(d.x, -d.y);                       // 0 = hacia abajo
  float body = smoothstep(width, 0.0, abs(a - ang));
  return body * smoothstep(0.0, 0.3, len) * exp(-len * 0.75);
}
void main(){
  float ar = uRes.x / uRes.y, t = uTime;
  vec2 p = vec2(vUv.x * ar, vUv.y);
  float haze = fbm(p * 2.4 + vec2(t * 0.018, -t * 0.024));
  float w = (cone(p, vec2(ar * 0.12, 1.15), -0.42 + sin(t * 0.05) * 0.16, 0.2)
           + cone(p, vec2(ar * 0.88, 1.15),  0.42 + sin(t * 0.041 + 2.0) * 0.16, 0.2)) * (0.45 + 0.55 * haze);
  float r = cone(p, vec2(ar * 0.5, 1.22), sin(t * 0.033 + 4.0) * 0.24, 0.14) * (0.4 + 0.6 * haze);
  float h = 0.0;
  for (int i = 0; i < 3; i++){
    float fi = float(i);
    vec2 q = (p - vec2(ar * (0.22 + 0.28 * fi), 0.02)) * vec2(1.0, 4.5);
    h += exp(-dot(q, q) * 5.0) * (0.65 + 0.35 * sin(t * 0.21 + fi * 2.1));
  }
  w *= 0.055; r = r * 0.08 + h * 0.06;
  // Salida premultiplicada: mezcla de blanco (w) y rojo (r) sobre el fondo de la página.
  vec3 red = vec3(0.859, 0.051, 0.082);
  gl_FragColor = vec4(vec3(w) + red * r, clamp(w + r, 0.0, 1.0));
}`;

const PT_VS = `
uniform float uTime; uniform float uPx; attribute float aSeed; attribute float aRed;
varying float vA; varying float vRed;
void main(){
  vec3 p = position;
  p.y = mod(p.y + uTime * (0.05 + aSeed * 0.08) + 6.0, 12.0) - 6.0;     // suben despacio y reaparecen abajo
  p.x += sin(uTime * 0.12 + aSeed * 6.283) * 0.35;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = (1.4 + aSeed * 2.2) * uPx * (8.0 / -mv.z);
  vA = smoothstep(-22.0, -6.0, mv.z) * (0.5 + 0.5 * sin(uTime * 0.6 + aSeed * 40.0)) * 0.5;
  vRed = aRed;
  gl_Position = projectionMatrix * mv;
}`;
const PT_FS = `
precision highp float; varying float vA; varying float vRed;
void main(){
  float d = length(gl_PointCoord - 0.5);
  float a = smoothstep(0.5, 0.0, d) * vA * mix(0.55, 0.8, vRed);
  vec3 c = mix(vec3(1.0), vec3(0.859, 0.051, 0.082), vRed);
  gl_FragColor = vec4(c * a, a);
}`;

function create(host) {
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ alpha: true, antialias: false, powerPreference: 'low-power' }); }
  catch { return null; }
  renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, .1, 60); camera.position.set(0, 0, 6);
  const bgMat = new THREE.ShaderMaterial({ uniforms: { uTime: { value: 0 }, uRes: { value: new THREE.Vector2(1, 1) } }, vertexShader: BG_VS, fragmentShader: BG_FS, transparent: true, premultipliedAlpha: true, depthTest: false, depthWrite: false });
  const bg = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), bgMat); bg.frustumCulled = false; bg.renderOrder = -1;
  scene.add(bg);

  // Partículas en suspensión repartidas en profundidad Z (semilla fija: siempre la misma composición).
  const N = 240; let s = 5; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const pos = new Float32Array(N * 3), seed = new Float32Array(N), red = new Float32Array(N);
  for (let i = 0; i < N; i++) { pos.set([(rnd() - .5) * 22, (rnd() - .5) * 12, -2 - rnd() * 18], i * 3); seed[i] = rnd(); red[i] = rnd() < .18 ? 1 : 0; }
  const ptGeo = new THREE.BufferGeometry();
  ptGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  ptGeo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
  ptGeo.setAttribute('aRed', new THREE.BufferAttribute(red, 1));
  const ptMat = new THREE.ShaderMaterial({ uniforms: { uTime: { value: 0 }, uPx: { value: renderer.getPixelRatio() } }, vertexShader: PT_VS, fragmentShader: PT_FS, transparent: true, premultipliedAlpha: true, depthWrite: false });
  const points = new THREE.Points(ptGeo, ptMat); points.frustumCulled = false;
  scene.add(points);

  const clock = new THREE.Clock();
  function frame(t) {
    bgMat.uniforms.uTime.value = ptMat.uniforms.uTime.value = t;
    camera.position.x = Math.sin(t * .031) * .7;           // deriva espacial discreta
    camera.position.y = Math.sin(t * .023 + 1.3) * .35;
    camera.lookAt(0, 0, -8);
    renderer.render(scene, camera);
  }
  function size() {
    const w = host.clientWidth || 1, h = host.clientHeight || 1;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.setSize(w, h, false);
    camera.aspect = w / h; camera.updateProjectionMatrix();
    bgMat.uniforms.uRes.value.set(w, h); ptMat.uniforms.uPx.value = renderer.getPixelRatio();
  }
  function run() {
    if (reduced.matches) { renderer.setAnimationLoop(null); frame(12); }   // un cuadro fijo: bucle en pausa
    else renderer.setAnimationLoop(() => frame(clock.getElapsedTime() + 12));
  }
  const ro = new ResizeObserver(() => { size(); if (reduced.matches) frame(12); });
  ro.observe(host);
  reduced.addEventListener('change', run);
  size(); run();
  return {
    dispose() {
      renderer.setAnimationLoop(null); ro.disconnect(); reduced.removeEventListener('change', run);
      bg.geometry.dispose(); bgMat.dispose(); ptGeo.dispose(); ptMat.dispose();
      renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove();
    },
  };
}

export function attachEventsBackground(view) {
  if (!view) return () => {};
  const style = document.createElement('style');
  style.textContent = `
#${view.id}{position:relative;z-index:0}
.evgl{position:fixed;top:0;right:0;bottom:0;z-index:-1;pointer-events:none}
.evgl canvas{display:block;width:100%;height:100%}`;
  document.head.appendChild(style);
  const host = document.createElement('div');
  host.className = 'evgl'; host.setAttribute('aria-hidden', 'true');
  let inst = null;
  // El lienzo cubre solo el área de contenido (a la derecha de la barra lateral).
  const place = () => { host.style.left = Math.max(0, view.parentElement.getBoundingClientRect().left) + 'px'; };
  const sync = () => {
    const on = view.classList.contains('on') && !document.body.classList.contains('locked');
    if (on && !inst) { view.prepend(host); place(); inst = create(host); if (!inst) host.remove(); }
    else if (!on && inst) { inst.dispose(); inst = null; host.remove(); }
  };
  addEventListener('resize', place);
  const mo = new MutationObserver(sync);
  mo.observe(view, { attributes: true, attributeFilter: ['class'] });
  mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  sync();
  return () => { mo.disconnect(); removeEventListener('resize', place); inst?.dispose(); inst = null; host.remove(); style.remove(); };
}
