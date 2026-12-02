import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Prueba de sobreventa con conexiones reales independientes: 4 hilos, cada uno con su propia
 * conexión SQLite al mismo archivo, intentan apartar boletas a la vez. Solo deben salir `capacity`.
 */
const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'puerta-')), 'concurrency.db');
process.env.NODE_ENV = 'test';
process.env.DB_PATH = file;
process.env.EMAIL_TRANSPORT = 'none';

const WORKER = `
  const { workerData, parentPort } = await import('node:worker_threads');
  process.env.NODE_ENV = 'test'; process.env.DB_PATH = workerData.file; process.env.EMAIL_TRANSPORT = 'none';
  const db = await import(workerData.root + '/src/db.js');
  const inv = await import(workerData.root + '/src/services/inventory.js');
  db.openDb(workerData.file);
  const event = db.one('SELECT * FROM events WHERE id = ?', workerData.eventId);
  const org = db.one('SELECT * FROM organizations WHERE id = ?', event.org_id);
  let ok = 0, soldOut = 0, other = [];
  for (let i = 0; i < workerData.attempts; i++) {
    try { inv.createHold({ event, org, items: [{ ticketTypeId: workerData.ttId, qty: workerData.qty }] }); ok++; }
    catch (e) { if (e.code === 'sold_out') soldOut++; else other.push(String(e.message)); }
  }
  db.closeDb();
  parentPort.postMessage({ ok, soldOut, other });
`;

test('sin sobreventa con 4 conexiones simultáneas al mismo archivo', async () => {
  const root = new URL('..', import.meta.url).href.replace(/\/$/, '');
  const db = await import('../src/db.js');
  db.openDb(file);
  const ts = new Date().toISOString();
  db.run(`INSERT INTO organizations (id, name, slug, created_at) VALUES ('org_c', 'Org', 'org-c', ?)`, ts);
  db.run(`INSERT INTO events (id, org_id, slug, code, name, starts_at, show_type, pulep_code, status, created_at, updated_at) VALUES ('evt_c', 'org_c', 'evt-c', 'TRV', 'Travis Scott', '2027-05-15T01:00:00.000Z', 'musica', 'TSM558', 'published', ?, ?)`, ts, ts);
  db.run(`INSERT INTO ticket_types (id, event_id, org_id, name, price, capacity, created_at) VALUES ('tt_c', 'evt_c', 'org_c', 'Pista', 350000, 100, ?)`, ts);

  const run = qty => Promise.all(Array.from({ length: 4 }, () => new Promise((resolve, reject) => {
    const w = new Worker(WORKER, { eval: true, type: 'module', workerData: { file, root, eventId: 'evt_c', ttId: 'tt_c', attempts: 60, qty } });
    w.once('message', resolve); w.once('error', reject);
  })));
  const results = await run(1);
  const ok = results.reduce((a, r) => a + r.ok, 0);
  assert.deepEqual(results.flatMap(r => r.other), [], 'sin errores inesperados (bloqueos, constraint)');
  assert.equal(ok, 100, 'exactamente el cupo');
  assert.equal(results.reduce((a, r) => a + r.soldOut, 0), 140);
  assert.deepEqual({ ...db.one(`SELECT sold, held, capacity FROM ticket_types WHERE id = 'tt_c'`) }, { sold: 0, held: 100, capacity: 100 });
  assert.equal(db.one(`SELECT COALESCE(SUM(qty),0) AS n FROM hold_items WHERE ticket_type_id = 'tt_c'`).n, 100);
  db.closeDb();
});
