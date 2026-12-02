import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

let db = null;
let depth = 0;
const stmts = new Map();

export function openDb(file = config.dbPath) {
  if (db) closeDb();
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const schema = fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
  db.exec(schema);
  return db;
}

export function closeDb() {
  if (!db) return;
  stmts.clear();
  db.close();
  db = null;
  depth = 0;
}

function stmt(sql) {
  let s = stmts.get(sql);
  if (!s) {
    s = db.prepare(sql);
    stmts.set(sql, s);
  }
  return s;
}

export const one = (sql, ...p) => stmt(sql).get(...p) ?? null;
export const all = (sql, ...p) => stmt(sql).all(...p);
export const run = (sql, ...p) => stmt(sql).run(...p);

/**
 * Transacción con BEGIN IMMEDIATE: toma el candado de escritura al inicio, así dos
 * procesos no pueden leer-y-escribir el mismo inventario a la vez. Anidable con SAVEPOINT.
 */
export function tx(fn) {
  if (depth > 0) {
    const sp = `sp${depth}`;
    db.exec(`SAVEPOINT ${sp}`);
    depth++;
    try {
      const r = fn();
      depth--;
      db.exec(`RELEASE ${sp}`);
      return r;
    } catch (e) {
      depth--;
      db.exec(`ROLLBACK TO ${sp}`);
      db.exec(`RELEASE ${sp}`);
      throw e;
    }
  }
  db.exec('BEGIN IMMEDIATE');
  depth = 1;
  try {
    const r = fn();
    if (r && typeof r.then === 'function') throw new Error('tx() no admite funciones async');
    db.exec('COMMIT');
    depth = 0;
    return r;
  } catch (e) {
    depth = 0;
    try { db.exec('ROLLBACK'); } catch { /* ya revertida */ }
    throw e;
  }
}
