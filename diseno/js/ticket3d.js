/* Boleta 3D de compra confirmada (Three.js).
   Uso:  import { showTicket3D } from './js/ticket3d.js';
         const accion = await showTicket3D({ event, tier, code, date, venue, holder });  // 'continue' | 'close'
   Monta su propio overlay, limita el pixelRatio a 2 y libera toda la memoria GPU al cerrarse. */
import * as THREE from 'three';

const C = { ink: '#191717', red: '#db0d15', white: '#ffffff' };
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const clamp01 = v => Math.min(1, Math.max(0, v));
const outCubic = k => 1 - Math.pow(1 - k, 3);
const outBack = k => 1 + 2.2 * Math.pow(k - 1, 3) + 1.2 * Math.pow(k - 1, 2);
let current = null;

const CSS = `
.t3d{position:fixed;inset:0;z-index:200;display:grid;grid-template-rows:1fr auto;background:rgba(25,23,23,.9);color:#fff}
.t3d canvas{position:absolute;inset:0;width:100%;height:100%;display:block}
.t3d-ui{position:relative;z-index:1;display:grid;justify-items:center;gap:14px;padding:0 24px 56px;text-align:center;pointer-events:none}
.t3d-ui h2{font:400 40px/1 var(--display,"Bebas Neue",sans-serif);letter-spacing:.02em}
.t3d-ui p{color:rgba(255,255,255,.66);max-width:46ch}
.t3d-actions{display:flex;gap:12px;pointer-events:auto}
.t3d-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}`;

function ensureStyle() {
  if (document.getElementById('t3dStyle')) return;
  const s = document.createElement('style'); s.id = 't3dStyle'; s.textContent = CSS; document.head.appendChild(s);
}

// Silueta de la boleta: esquinas redondeadas y muescas en el troquel (arriba y abajo).
function ticketShape(W, H, px, r = .09, nr = .13) {
  const s = new THREE.Shape(), x0 = -W / 2, x1 = W / 2, y0 = -H / 2, y1 = H / 2;
  s.moveTo(x0 + r, y0);
  s.lineTo(px - nr, y0); s.absarc(px, y0, nr, Math.PI, 0, true);
  s.lineTo(x1 - r, y0); s.absarc(x1 - r, y0 + r, r, -Math.PI / 2, 0, false);
  s.lineTo(x1, y1 - r); s.absarc(x1 - r, y1 - r, r, 0, Math.PI / 2, false);
  s.lineTo(px + nr, y1); s.absarc(px, y1, nr, 0, Math.PI, true);
  s.lineTo(x0 + r, y1); s.absarc(x0 + r, y1 - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(x0, y0 + r); s.absarc(x0 + r, y0 + r, r, Math.PI, Math.PI * 1.5, false);
  return s;
}
function remapUv(geo, W, H) {
  const p = geo.attributes.position, uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) { uv[i * 2] = p.getX(i) / W + .5; uv[i * 2 + 1] = p.getY(i) / H + .5; }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

// Cara frontal dibujada en un canvas de alta resolución con los datos de la compra.
async function faceTexture({ event, tier, code, date, venue, holder }, perf, anisotropy) {
  try { await Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 800))]); } catch {}
  const w = 2048, h = Math.round(w * 1.5 / 3.4), cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const g = cv.getContext('2d'), X = perf * w, pad = 96;
  // Ajusta el tamaño de un texto Bebas Neue para que quepa en el ancho disponible.
  const fit = (txt, size, max) => { let s = size; do { g.font = `400 ${s}px "Bebas Neue", Impact, sans-serif`; s -= 4; } while (g.measureText(txt).width > max && s > 20); };
  g.fillStyle = C.ink; g.fillRect(0, 0, w, h);
  g.fillStyle = C.red; g.fillRect(X, 0, w - X, h);
  // Marca
  g.fillStyle = C.red; g.fillRect(pad, pad, 34, 34);
  g.fillStyle = C.white; g.font = '400 58px "Bebas Neue", Impact, sans-serif'; g.textBaseline = 'top';
  g.fillText('PUERTA', pad + 54, pad - 6);
  g.globalAlpha = .6; g.font = '500 30px Poppins, system-ui, sans-serif'; g.fillText('Boleta digital', pad + 236, pad + 12); g.globalAlpha = 1;
  // Evento
  g.fillStyle = C.white; g.textBaseline = 'alphabetic';
  const title = String(event || 'Evento').toUpperCase();
  fit(title, 230, X - pad * 2); g.fillText(title, pad, pad + 290);
  // Tipo de entrada
  g.fillStyle = C.red; const tierTxt = String(tier || 'General').toUpperCase();
  fit(tierTxt, 104, X - pad * 2); g.fillText(tierTxt, pad, pad + 410);
  // Datos
  g.fillStyle = C.white; g.globalAlpha = .7; g.font = '500 34px Poppins, system-ui, sans-serif';
  const meta = [date, venue].filter(Boolean).join('   /   ');
  if (meta) g.fillText(meta, pad, pad + 480);
  if (holder) g.fillText(holder, pad, pad + 530);
  g.globalAlpha = 1;
  // Código de confirmación
  g.globalAlpha = .6; g.font = '500 28px Poppins, system-ui, sans-serif'; g.fillText('Código de confirmación', pad, h - pad - 74); g.globalAlpha = 1;
  g.font = '600 64px Poppins, system-ui, sans-serif'; g.fillText(code, pad, h - pad);
  // Barras derivadas del código
  let hsh = 7; for (const ch of code) hsh = (Math.imul(hsh, 31) + ch.charCodeAt(0)) >>> 0;
  let bx = X - pad - 520;
  g.fillStyle = C.white;
  while (bx < X - pad) { hsh = (Math.imul(hsh, 1103515245) + 12345) >>> 0; const bw = 4 + (hsh >>> 28) * 2; if ((hsh >>> 8) & 1) g.fillRect(bx, h - pad - 120, bw, 120); bx += bw + 6; }
  // Troquel punteado
  g.strokeStyle = C.white; g.globalAlpha = .55; g.lineWidth = 5; g.setLineDash([18, 16]);
  g.beginPath(); g.moveTo(X, 40); g.lineTo(X, h - 40); g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
  // Talón
  g.save(); g.translate(X + (w - X) / 2, h / 2); g.rotate(-Math.PI / 2);
  g.fillStyle = C.white; g.textAlign = 'center';
  g.font = '400 132px "Bebas Neue", Impact, sans-serif'; g.fillText('ADMITE 1', 0, -20);
  g.font = '600 46px Poppins, system-ui, sans-serif'; g.fillText(code, 0, 70);
  g.restore();
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.NoColorSpace;      // valores sRGB tal cual: colores exactos de la paleta
  tex.anisotropy = anisotropy;
  return tex;
}

const FRONT_VS = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const FRONT_FS = `
uniform sampler2D map; uniform float uSweep; uniform float uSpec; uniform vec2 uTilt; varying vec2 vUv;
void main(){
  vec3 c = texture2D(map, vUv).rgb;
  float d = (vUv.x * .82 + vUv.y * .45) - uSweep;               // banda diagonal del destello
  float band = exp(-d * d * 160.0) * .7 + exp(-d * d * 14.0) * .14;
  float sheen = .05 * dot(uTilt, vUv - .5);                      // brillo leve según la inclinación
  gl_FragColor = vec4(mix(c, vec3(1.0), clamp(band * uSpec + sheen, 0.0, 1.0)), 1.0);
}`;

export function showTicket3D(data = {}) {
  current?.close('close');
  ensureStyle();
  const info = { event: data.event || 'Evento', tier: data.tier || 'General', code: data.code || makeCode(), date: data.date, venue: data.venue, holder: data.holder };
  const back = document.activeElement;
  const root = document.createElement('div');
  root.className = 't3d'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-labelledby', 't3dH');
  root.innerHTML = `<div class="t3d-stage" aria-hidden="true"></div>
    <div class="t3d-ui"><h2 id="t3dH">Compra confirmada</h2>
      <p>Tu boleta para ${esc(info.event)} está lista. También te la enviamos al correo.</p>
      <p class="t3d-sr">Boleta: ${esc(info.event)}, ${esc(info.tier)}, código ${esc(info.code)}.</p>
      <div class="t3d-actions"><button class="btn" type="button" data-act="close">Cerrar</button><button class="btn btn-red" type="button" data-act="continue">Continuar</button></div>
    </div>`;
  document.body.appendChild(root);

  let renderer;
  try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' }); }
  catch { renderer = null; }   // sin WebGL: queda el mensaje con los botones
  let resolveFn; const done = new Promise(r => (resolveFn = r));
  const W = 3.4, H = 1.5, D = .05, PERF = .76;
  let scene, camera, ticket, frontMat, clock, raf = false;
  const tilt = { x: 0, y: 0, tx: 0, ty: 0 };
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();

  if (renderer) {
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setClearColor(0x000000, 0);
    root.prepend(renderer.domElement);
    renderer.domElement.setAttribute('aria-hidden', 'true');
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(30, 1, .1, 60); camera.position.set(0, .35, 8);
    scene.add(new THREE.AmbientLight(0xffffff, .5));
    const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(-3, 4, 5); scene.add(key);

    const shape = ticketShape(W, H, -W / 2 + PERF * W);
    const body = new THREE.ExtrudeGeometry(shape, { depth: D, bevelEnabled: false, curveSegments: 24 }).translate(0, 0, -D / 2);
    const face = remapUv(new THREE.ShapeGeometry(shape, 24), W, H);
    frontMat = new THREE.ShaderMaterial({ uniforms: { map: { value: null }, uSweep: { value: -1 }, uSpec: { value: 0 }, uTilt: { value: new THREE.Vector2() } }, vertexShader: FRONT_VS, fragmentShader: FRONT_FS });
    ticket = new THREE.Group();
    const front = new THREE.Mesh(face, frontMat); front.position.z = D / 2 + .0008;
    const backFace = new THREE.Mesh(face, new THREE.MeshBasicMaterial({ color: C.red })); backFace.rotation.y = Math.PI; backFace.position.z = -D / 2 - .0008;
    ticket.add(new THREE.Mesh(body, new THREE.MeshLambertMaterial({ color: C.white })), front, backFace);
    ticket.userData.front = front;
    scene.add(ticket);
    faceTexture(info, PERF, renderer.capabilities.getMaxAnisotropy()).then(t => { if (frontMat) { frontMat.uniforms.map.value = t; if (!raf) frame(); } });
    clock = new THREE.Clock();
  }

  function size() {
    if (!renderer) return;
    const w = innerWidth, h = innerHeight;
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
    const visW = 2 * camera.position.z * Math.tan(THREE.MathUtils.degToRad(15)) * camera.aspect;
    ticket.scale.setScalar(Math.min(1, visW * .78 / W));
  }

  function frame() {
    if (!renderer || !frontMat.uniforms.map.value) return;
    const still = reduced.matches, t = still ? 9 : clock.getElapsedTime();
    // Entrada desde atrás girando en X e Y, luego un destello diagonal al estabilizarse.
    const k = clamp01(t / 1.5), e = outCubic(k);
    const dt = Math.min(.05, t - (frame.last || 0)); frame.last = t;
    const damp = 1 - Math.exp(-6 * dt);
    tilt.x += (tilt.tx - tilt.x) * damp; tilt.y += (tilt.ty - tilt.y) * damp;
    const float = still ? 0 : Math.sin(t * 1.1) * .025 * clamp01(t - 1.5);
    ticket.position.set(0, .45 + float, -10 * (1 - e));
    ticket.rotation.set(-1.15 * (1 - outBack(k)) + tilt.x, 2.7 * (1 - e) + tilt.y, -.25 * (1 - e));
    const sw = clamp01((t - 1.45) / 1.0);
    frontMat.uniforms.uSweep.value = -.5 + sw * 2.1;
    frontMat.uniforms.uSpec.value = still ? 0 : (sw > 0 && sw < 1 ? 1 : 0);
    frontMat.uniforms.uTilt.value.set(tilt.y * 4, -tilt.x * 4);
    renderer.render(scene, camera);
  }

  // Inclinación sutil al mover el cursor sobre la boleta.
  const onMove = e => {
    if (!renderer || reduced.matches) return;
    ndc.set(e.clientX / innerWidth * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObject(ticket.userData.front)[0];
    if (hit) { const uv = hit.uv; tilt.ty = (uv.x - .5) * .32; tilt.tx = -(uv.y - .5) * .28; }
    else { tilt.tx = tilt.ty = 0; }
  };
  const onKey = e => {
    if (e.key === 'Escape') close('close');
    if (e.key === 'Tab') { const b = [...root.querySelectorAll('button')]; const i = b.indexOf(document.activeElement); if (e.shiftKey ? i <= 0 : i === b.length - 1) { e.preventDefault(); b[e.shiftKey ? b.length - 1 : 0].focus(); } }
  };
  const onResize = () => { size(); if (!raf) frame(); };
  root.addEventListener('pointermove', onMove, { passive: true });
  root.addEventListener('click', e => { const a = e.target.closest('[data-act]'); if (a) close(a.dataset.act); });
  document.addEventListener('keydown', onKey);
  addEventListener('resize', onResize);

  size();
  if (renderer && !reduced.matches) { raf = true; renderer.setAnimationLoop(frame); }
  else frame();
  root.querySelector('[data-act="continue"]').focus();
  if (!reduced.matches) root.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: 'ease-out' });

  let closed = false;
  function close(action) {
    if (closed) return; closed = true;
    removeEventListener('resize', onResize); document.removeEventListener('keydown', onKey);
    const finish = () => {
      if (renderer) {
        renderer.setAnimationLoop(null);
        const seen = new Set();
        scene.traverse(o => {
          if (o.geometry && !seen.has(o.geometry)) { seen.add(o.geometry); o.geometry.dispose(); }
          if (o.material && !seen.has(o.material)) { seen.add(o.material); o.material.uniforms?.map?.value?.dispose(); o.material.dispose(); }
        });
        renderer.dispose(); renderer.forceContextLoss();
        frontMat = null;
      }
      root.remove();
      if (current === api) current = null;
      back?.focus?.();
      resolveFn(action);
    };
    if (reduced.matches) finish();
    else root.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, easing: 'ease-in', fill: 'forwards' }).finished.then(finish, finish);
  }
  const api = { close, done };
  current = api;
  return done;
}

function makeCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', b = crypto.getRandomValues(new Uint8Array(8));
  return 'PU-' + [...b].map(x => A[x % A.length]).join('').replace(/(.{4})/, '$1-');
}
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); }
