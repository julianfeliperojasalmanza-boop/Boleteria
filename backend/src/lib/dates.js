import { config } from '../config.js';
import { now } from './util.js';

const OFFSET_MS = config.timezoneOffsetMin * 60000; // Bogotá UTC-5
const DAY = 86400000;

/** Convierte una fecha local de Bogotá ("2027-03-12T20:00") o ISO con zona a ISO UTC. */
export function parseDate(v) {
  if (v == null || v === '') return null;
  const s = String(v).trim();
  const hasZone = /([zZ]|[+-]\d{2}:?\d{2})$/.test(s);
  const d = new Date(hasZone ? s : (s.length === 10 ? `${s}T00:00:00-05:00` : `${s}-05:00`));
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

/** Partes de la fecha en hora de Bogotá. */
export function bogotaParts(d = now()) {
  const x = new Date(new Date(d).getTime() + OFFSET_MS);
  return { y: x.getUTCFullYear(), m: x.getUTCMonth() + 1, d: x.getUTCDate(), h: x.getUTCHours(), dow: x.getUTCDay(), date: x.toISOString().slice(0, 10) };
}
export const bogotaDate = d => bogotaParts(d).date;
/** Medianoche de Bogotá del día dado (YYYY-MM-DD) como ISO UTC. */
export const bogotaMidnight = ymd => new Date(Date.parse(`${ymd}T00:00:00Z`) - OFFSET_MS).toISOString();

function addDaysYmd(ymd, n) { return new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10); }
function ymdOf(y, m, d) { return new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10); }
function nextMonday(ymd) { const dow = new Date(`${ymd}T00:00:00Z`).getUTCDay(); return dow === 1 ? ymd : addDaysYmd(ymd, (8 - dow) % 7); }

function easter(y) { // algoritmo gregoriano anónimo
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return ymdOf(y, month, day);
}

const holidayCache = new Map();
/** Festivos de Colombia (Ley 51 de 1983, "Ley Emiliani"). */
export function colombianHolidays(y) {
  if (holidayCache.has(y)) return holidayCache.get(y);
  const set = new Set([ymdOf(y, 1, 1), ymdOf(y, 5, 1), ymdOf(y, 7, 20), ymdOf(y, 8, 7), ymdOf(y, 12, 8), ymdOf(y, 12, 25)]);
  for (const [m, d] of [[1, 6], [3, 19], [6, 29], [8, 15], [10, 12], [11, 1], [11, 11]]) set.add(nextMonday(ymdOf(y, m, d)));
  const e = easter(y);
  set.add(addDaysYmd(e, -3)); set.add(addDaysYmd(e, -2));
  set.add(addDaysYmd(e, 43)); set.add(addDaysYmd(e, 64)); set.add(addDaysYmd(e, 71));
  holidayCache.set(y, set);
  return set;
}
export function isBusinessDay(ymd) {
  const dow = new Date(`${ymd}T00:00:00Z`).getUTCDay();
  return dow !== 0 && dow !== 6 && !colombianHolidays(Number(ymd.slice(0, 4))).has(ymd);
}
/** Siguiente día hábil en Bogotá después de la fecha dada, como ISO UTC a medianoche local. */
export function nextBusinessDay(d = now()) {
  let ymd = addDaysYmd(bogotaDate(d), 1);
  while (!isBusinessDay(ymd)) ymd = addDaysYmd(ymd, 1);
  return bogotaMidnight(ymd);
}
export const addDays = (iso, n) => new Date(Date.parse(iso) + n * DAY).toISOString();
export const addMinutes = (iso, n) => new Date(Date.parse(iso) + n * 60000).toISOString();
