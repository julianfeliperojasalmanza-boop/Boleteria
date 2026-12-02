import { HttpError } from './http.js';
import { parseDate } from './dates.js';

/**
 * Validador acumulativo: junta todos los errores y responde 422 con un mapa campo → mensaje.
 *   const v = new V(body); const name = v.str('name', {required:true, max:120}); v.done();
 */
export class V {
  constructor(src = {}, prefix = '') { this.src = src || {}; this.prefix = prefix; this.errors = {}; }
  err(field, msg) { this.errors[this.prefix + field] ??= msg; }
  has(f) { return this.src[f] !== undefined; }
  str(f, { required = false, min = 0, max = 500, pattern, msg, trim = true, def } = {}) {
    let v = this.src[f];
    if (v == null || v === '') { if (required) this.err(f, msg || 'Es obligatorio.'); return def ?? (v === '' ? null : undefined); }
    if (typeof v !== 'string' && typeof v !== 'number') { this.err(f, 'Debe ser texto.'); return undefined; }
    v = String(v); if (trim) v = v.trim();
    if (v.length < min) this.err(f, `Debe tener al menos ${min} caracteres.`);
    if (v.length > max) this.err(f, `Debe tener máximo ${max} caracteres.`);
    if (pattern && !pattern.test(v)) this.err(f, msg || 'Formato inválido.');
    return v;
  }
  int(f, { required = false, min = -Infinity, max = Infinity, def } = {}) {
    const v = this.src[f];
    if (v == null || v === '') { if (required) this.err(f, 'Es obligatorio.'); return def; }
    const n = Number(v);
    if (!Number.isInteger(n)) { this.err(f, 'Debe ser un número entero.'); return undefined; }
    if (n < min) this.err(f, `Debe ser mayor o igual a ${min}.`);
    if (n > max) this.err(f, `Debe ser menor o igual a ${max}.`);
    return n;
  }
  num(f, { required = false, min = -Infinity, max = Infinity, def } = {}) {
    const v = this.src[f];
    if (v == null || v === '') { if (required) this.err(f, 'Es obligatorio.'); return def; }
    const n = Number(v);
    if (!Number.isFinite(n)) { this.err(f, 'Debe ser un número.'); return undefined; }
    if (n < min) this.err(f, `Debe ser mayor o igual a ${min}.`);
    if (n > max) this.err(f, `Debe ser menor o igual a ${max}.`);
    return n;
  }
  bool(f, { def } = {}) {
    const v = this.src[f];
    if (v == null) return def;
    if (typeof v !== 'boolean') { this.err(f, 'Debe ser verdadero o falso.'); return undefined; }
    return v;
  }
  oneOf(f, values, { required = false, def } = {}) {
    const v = this.src[f];
    if (v == null || v === '') { if (required) this.err(f, 'Es obligatorio.'); return def; }
    if (!values.includes(v)) { this.err(f, `Debe ser uno de: ${values.join(', ')}.`); return undefined; }
    return v;
  }
  date(f, { required = false } = {}) {
    const v = this.src[f];
    if (v == null || v === '') { if (required) this.err(f, 'Es obligatorio.'); return v === null || v === '' ? null : undefined; }
    const d = parseDate(v);
    if (d === undefined) this.err(f, 'Fecha inválida. Usa el formato 2027-03-12T20:00.');
    return d;
  }
  email(f, { required = false } = {}) {
    const v = this.str(f, { required, max: 254 });
    if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) this.err(f, 'Correo electrónico inválido.');
    return v ? v.toLowerCase() : v;
  }
  check(cond, f, msg) { if (!cond) this.err(f, msg); }
  done() {
    if (Object.keys(this.errors).length) throw new HttpError(422, 'validation_failed', 'Revisa los campos marcados.', this.errors);
  }
}

/* ---------- Documentos de identidad (Colombia) ---------- */
export const DOC_TYPES = {
  CC: 'Cédula de ciudadanía',
  CE: 'Cédula de extranjería',
  TI: 'Tarjeta de identidad',
  PA: 'Pasaporte',
  PPT: 'Permiso por protección temporal',
  NIT: 'NIT',
};

/** Dígito de verificación del NIT (algoritmo DIAN, módulo 11). */
export function nitCheckDigit(base) {
  const w = [3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71];
  const digits = String(base).replace(/\D/g, '').split('').reverse();
  const s = digits.reduce((a, d, i) => a + Number(d) * w[i], 0) % 11;
  return s > 1 ? 11 - s : s;
}

/** Normaliza y valida un documento. Devuelve {number} o {error}. */
export function validateDocument(type, number) {
  if (!DOC_TYPES[type]) return { error: `Tipo de documento inválido. Usa: ${Object.keys(DOC_TYPES).join(', ')}.` };
  const raw = String(number ?? '').trim().toUpperCase();
  if (!raw) return { error: 'Escribe el número de documento.' };
  if (type === 'NIT') {
    const m = raw.replace(/[.\s]/g, '').match(/^(\d{6,15})-?(\d)?$/);
    if (!m) return { error: 'El NIT debe tener entre 6 y 15 dígitos, con o sin dígito de verificación.' };
    const dv = nitCheckDigit(m[1]);
    if (m[2] !== undefined && Number(m[2]) !== dv) return { error: `El dígito de verificación no coincide. Para ${m[1]} es ${dv}.` };
    return { number: `${m[1]}-${dv}` };
  }
  const clean = raw.replace(/[.\s-]/g, '');
  if (['CC', 'TI'].includes(type) && !/^\d{5,11}$/.test(clean)) return { error: 'Debe tener entre 5 y 11 dígitos, sin letras.' };
  if (type === 'CE' && !/^[A-Z0-9]{5,12}$/.test(clean)) return { error: 'Debe tener entre 5 y 12 caracteres.' };
  if (['PA', 'PPT'].includes(type) && !/^[A-Z0-9]{5,20}$/.test(clean)) return { error: 'Debe tener entre 5 y 20 letras o números.' };
  return { number: clean };
}
