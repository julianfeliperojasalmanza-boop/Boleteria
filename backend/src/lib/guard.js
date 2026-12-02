import { one, run } from '../db.js';
import { nowIso } from './util.js';
import { HttpError } from './http.js';

/**
 * Idempotencia por encabezado `Idempotency-Key`: si el cliente reintenta la misma petición
 * (doble clic, red inestable) recibe la misma respuesta y no se crea un segundo apartado u orden.
 * Los errores no se guardan, así un reintento después de corregir los datos sí se procesa.
 */
export function idempotent(ctx, scope, fn) {
  const key = ctx.req.headers['idempotency-key'];
  if (!key) return fn();
  if (String(key).length > 120) throw new HttpError(400, 'bad_idempotency_key', 'Idempotency-Key demasiado larga.');
  const prev = one('SELECT status_code, response FROM idempotency_keys WHERE scope = ? AND key = ?', scope, key);
  if (prev) return { __status: prev.status_code, body: JSON.parse(prev.response) };
  const out = fn();
  const status = out?.__status ?? 200;
  const body = out?.__status ? out.body : out;
  run('INSERT OR IGNORE INTO idempotency_keys (scope, key, status_code, response, created_at) VALUES (?,?,?,?,?)', scope, key, status, JSON.stringify(body ?? null), nowIso());
  return out;
}

/** Límite de peticiones en memoria (ventana deslizante simple por IP y ruta). */
const buckets = new Map();
export function rateLimit(ctx, name, { max, windowMs }) {
  if (process.env.NODE_ENV === 'test') return;
  const k = `${name}:${ctx.ip}`;
  const t = Date.now();
  const b = buckets.get(k);
  if (!b || t - b.start > windowMs) { buckets.set(k, { start: t, n: 1 }); return; }
  if (++b.n > max) {
    ctx.res.setHeader('Retry-After', Math.ceil((b.start + windowMs - t) / 1000));
    throw new HttpError(429, 'rate_limited', 'Demasiados intentos. Espera un momento y vuelve a intentar.');
  }
}
setInterval(() => { const t = Date.now(); for (const [k, b] of buckets) if (t - b.start > 600000) buckets.delete(k); }, 60000).unref();
export const resetRateLimits = () => buckets.clear();
