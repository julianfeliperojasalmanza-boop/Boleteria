import { one, run, all } from '../db.js';
import { id, nowIso, now, json } from '../lib/util.js';

/**
 * Cola de trabajos en la base de datos. Un solo worker en el mismo proceso la consume;
 * con Postgres se cambiaría la toma del trabajo por SELECT ... FOR UPDATE SKIP LOCKED.
 */
const handlers = new Map();
export const registerJob = (type, fn) => handlers.set(type, fn);

export function enqueue(type, payload = {}, { runAt, uniqueKey, maxAttempts = 5 } = {}) {
  const jid = id('job');
  const r = run(`INSERT OR IGNORE INTO jobs (id, type, payload, status, run_at, max_attempts, unique_key, created_at) VALUES (?,?,?,?,?,?,?,?)`,
    jid, type, JSON.stringify(payload), 'queued', runAt || nowIso(), maxAttempts, uniqueKey ?? null, nowIso());
  return r.changes ? jid : null;
}

function claim() {
  const j = one(`SELECT * FROM jobs WHERE status = 'queued' AND run_at <= ? ORDER BY run_at LIMIT 1`, nowIso());
  if (!j) return null;
  const r = run(`UPDATE jobs SET status = 'running', attempts = attempts + 1 WHERE id = ? AND status = 'queued'`, j.id);
  return r.changes ? { ...j, attempts: j.attempts + 1 } : null;
}

async function runOne(j) {
  const fn = handlers.get(j.type);
  try {
    if (!fn) throw new Error(`Sin manejador para el trabajo ${j.type}`);
    await fn(json(j.payload, {}), j);
    run(`UPDATE jobs SET status = 'done', finished_at = ?, last_error = NULL WHERE id = ?`, nowIso(), j.id);
  } catch (e) {
    const final = j.attempts >= j.max_attempts;
    const backoff = Math.min(3600, 2 ** j.attempts * 15) * 1000;
    run(`UPDATE jobs SET status = ?, run_at = ?, last_error = ?, finished_at = ? WHERE id = ?`,
      final ? 'failed' : 'queued', new Date(now().getTime() + backoff).toISOString(), String(e.stack || e).slice(0, 2000), final ? nowIso() : null, j.id);
    if (final) console.error(`[jobs] ${j.type} falló definitivamente:`, e.message);
  }
}

/** Procesa los trabajos vencidos (máximo `limit`). Devuelve cuántos corrió. */
export async function drain(limit = 500) {
  let n = 0;
  for (; n < limit; n++) {
    const j = claim();
    if (!j) break;
    await runOne(j);
  }
  return n;
}

let timer = null, busy = false;
const recurring = [];
/** Tareas periódicas: cada tick se encolan con una clave única por ventana de tiempo. */
export function every(type, ms, payload = {}) { recurring.push({ type, ms, payload }); }

export function startWorker(intervalMs = 500) {
  if (timer) return;
  timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const t = now().getTime();
      for (const r of recurring) enqueue(r.type, r.payload, { uniqueKey: `${r.type}:${Math.floor(t / r.ms)}`, maxAttempts: 1 });
      await drain(100);
    } catch (e) { console.error('[jobs] tick', e); }
    finally { busy = false; }
  }, intervalMs);
  timer.unref?.();
}
export function stopWorker() { clearInterval(timer); timer = null; }

export function jobStats() {
  return all(`SELECT type, status, COUNT(*) AS n FROM jobs GROUP BY type, status ORDER BY type`);
}
