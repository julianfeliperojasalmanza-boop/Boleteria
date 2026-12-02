import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { config } from '../config.js';

/* ---------- Reloj (se puede adelantar en pruebas) ---------- */
let offsetMs = 0;
export const now = () => new Date(Date.now() + offsetMs);
export const nowIso = () => now().toISOString();
export const clock = {
  advance(ms) { offsetMs += ms; },
  reset() { offsetMs = 0; },
};

/* ---------- Identificadores y tokens ---------- */
const B32 = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function randomCode(len = 8) {
  const bytes = crypto.randomBytes(len);
  let s = '';
  for (let i = 0; i < len; i++) s += B32[bytes[i] % B32.length];
  return s;
}
export const id = prefix => `${prefix}_${crypto.randomBytes(10).toString('base64url')}`;
export const token = () => crypto.randomBytes(32).toString('base64url');
export const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
export const hmac = (s, key = config.secret) => crypto.createHmac('sha256', key).update(s).digest('hex');
export function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/* ---------- Contraseñas (scrypt) ---------- */
export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}
export function verifyPassword(pw, stored) {
  const [alg, salt, key] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const k = crypto.scryptSync(pw, Buffer.from(salt, 'base64'), 64, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(k, Buffer.from(key, 'base64'));
}

/* ---------- Varios ---------- */
export const slugify = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
export const json = (s, d = null) => { try { return s == null ? d : JSON.parse(s); } catch { return d; } };
export const sum = (arr, f = x => x) => arr.reduce((a, x) => a + f(x), 0);

/* ---------- Bus de eventos en memoria (para SSE en tiempo real) ---------- */
export const bus = new EventEmitter();
bus.setMaxListeners(0);
export const emitEventChange = (eventId, kind) => bus.emit(`event:${eventId}`, { kind, at: nowIso() });
