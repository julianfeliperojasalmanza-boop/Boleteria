import { one, all, run, tx } from '../db.js';
import { config } from '../config.js';
import { id, nowIso, slugify, json, randomCode, emitEventChange } from '../lib/util.js';
import { fail, notFound } from '../lib/http.js';
import { V } from '../lib/validate.js';
import { SHOW_TYPES, parafiscalInfo, isPerformingArts } from '../lib/pricing.js';
import { audit } from './audit.js';

/* ---------- Serializadores ---------- */
export function ticketTypeStatus(tt, event, at = nowIso()) {
  const start = tt.sales_start || event.sales_start, end = tt.sales_end || event.sales_end || event.starts_at;
  if (!tt.active) return 'hidden';
  if (tt.sold >= tt.capacity) return 'sold_out';
  if (tt.sold + tt.held >= tt.capacity) return 'all_held';
  if (start && at < start) return 'not_started';
  if (end && at > end) return 'ended';
  return 'on_sale';
}

export function serializeTicketType(tt, event, { admin = false } = {}) {
  const para = parafiscalInfo(event);
  const base = {
    id: tt.id, name: tt.name, description: tt.description, price: tt.price,
    imageUrl: tt.image_url || null, // si es null, el frontend no deja espacio para imagen
    salesStart: tt.sales_start || event.sales_start || null, salesEnd: tt.sales_end || event.sales_end || event.starts_at,
    maxPerOrder: tt.max_per_order, status: ticketTypeStatus(tt, event),
    available: Math.max(0, tt.capacity - tt.sold - tt.held),
    parafiscal: para.applies && tt.price >= para.threshold,
  };
  if (admin) Object.assign(base, { capacity: tt.capacity, sold: tt.sold, held: tt.held, active: !!tt.active, sort: tt.sort });
  return base;
}

export function serializeEvent(e, { admin = false, ticketTypes } = {}) {
  const tts = ticketTypes ?? all('SELECT * FROM ticket_types WHERE event_id = ? ORDER BY sort, created_at', e.id);
  const para = parafiscalInfo(e);
  const out = {
    id: e.id, slug: e.slug, code: e.code, name: e.name, subtitle: e.subtitle, description: e.description,
    venue: e.venue, city: e.city, startsAt: e.starts_at, endsAt: e.ends_at, doorsAt: e.doors_at, minAge: e.min_age,
    showType: e.show_type, showTypeLabel: SHOW_TYPES[e.show_type]?.label ?? null, performingArts: isPerformingArts(e.show_type),
    pulepCode: e.pulep_code, status: e.status, salesStart: e.sales_start, salesEnd: e.sales_end,
    form: { mode: e.form_mode, ...(e.form_mode === 'custom' ? json(e.form_config, {}) : {}) },
    refundPolicy: { ...json(e.refund_policy, { type: 'none' }), onCancellation: { automatic: true, includesServiceFee: true, editable: false } },
    parafiscal: { applies: para.applies, threshold: para.threshold, rate: para.rate, uvtYear: para.uvt.year, uvtValue: para.uvt.value, uvtProvisional: para.uvt.provisional },
    ticketTypes: tts.filter(t => admin || t.active).map(t => serializeTicketType(t, e, { admin })),
  };
  if (admin) Object.assign(out, { cancelledAt: e.cancelled_at, cancelReason: e.cancel_reason, publishedAt: e.published_at, createdAt: e.created_at, updatedAt: e.updated_at, publishIssues: publishIssues(e, tts) });
  return out;
}

/* ---------- Lectura ---------- */
export function getEvent(orgId, eventId) {
  const e = one('SELECT * FROM events WHERE id = ? AND org_id = ?', eventId, orgId);
  if (!e) notFound('El evento');
  return e;
}
export function listEvents(orgId) { return all('SELECT * FROM events WHERE org_id = ? ORDER BY starts_at', orgId); }
export function getPublicEvent(slug) {
  const e = one(`SELECT * FROM events WHERE slug = ? AND status IN ('published','cancelled','completed')`, slug);
  if (!e) notFound('El evento');
  return e;
}

/* ---------- Escritura ---------- */
function readEventFields(v, { creating }) {
  const f = {};
  const put = (k, val) => { if (val !== undefined) f[k] = val; };
  put('name', v.str('name', { required: creating, max: 140 }));
  const code = v.str('code', { pattern: /^[A-Za-z0-9]{2,5}$/, msg: 'De 2 a 5 letras o números (aparece en cada boleta, p. ej. A7X).' });
  if (code) f.code = code.toUpperCase();
  put('subtitle', v.str('subtitle', { max: 160 }));
  put('description', v.str('description', { max: 5000 }));
  put('venue', v.str('venue', { max: 160 }));
  put('city', v.str('city', { max: 80 }));
  put('starts_at', v.date('startsAt', { required: creating }));
  put('ends_at', v.date('endsAt'));
  put('doors_at', v.date('doorsAt'));
  put('min_age', v.int('minAge', { min: 0, max: 99 }));
  put('show_type', v.oneOf('showType', Object.keys(SHOW_TYPES)));
  const pulep = v.str('pulepCode', { max: 20 });
  if (pulep !== undefined) {
    f.pulep_code = pulep ? pulep.toUpperCase() : null;
    if (f.pulep_code && !config.pulepPattern.test(f.pulep_code)) v.err('pulepCode', 'El código PULEP no tiene el formato esperado (por ejemplo KTR482).');
  }
  put('sales_start', v.date('salesStart'));
  put('sales_end', v.date('salesEnd'));
  return f;
}

export function createEvent(ctx, body) {
  const v = new V(body);
  const f = readEventFields(v, { creating: true });
  v.done();
  const eid = id('evt');
  let slug = slugify(body.slug || `${f.name} ${f.city || ''}`) || 'evento';
  if (one('SELECT 1 FROM events WHERE slug = ?', slug)) slug = `${slug}-${randomCode(4).toLowerCase()}`;
  const code = f.code ?? ((f.name.normalize('NFD').replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase() || 'EVT').padEnd(3, 'X'));
  delete f.code;
  const ts = nowIso();
  run(`INSERT INTO events (id, org_id, slug, code, name, subtitle, description, venue, city, starts_at, ends_at, doors_at, min_age, show_type, pulep_code, sales_start, sales_end, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    eid, ctx.org.id, slug, code, f.name, f.subtitle ?? null, f.description ?? null, f.venue ?? null, f.city ?? null, f.starts_at, f.ends_at ?? null,
    f.doors_at ?? null, f.min_age ?? null, f.show_type ?? null, f.pulep_code ?? null, f.sales_start ?? null, f.sales_end ?? null, ts, ts);
  audit(ctx, 'event.created', 'event', eid, { name: f.name });
  return one('SELECT * FROM events WHERE id = ?', eid);
}

export function updateEvent(ctx, e, body) {
  if (e.status === 'cancelled' || e.status === 'completed') fail(409, 'event_closed', 'Un evento cancelado o terminado ya no se puede editar.');
  const v = new V(body);
  const f = readEventFields(v, { creating: false });
  if (f.code && f.code !== e.code && one('SELECT 1 FROM tickets WHERE event_id = ?', e.id)) v.err('code', 'El evento ya tiene boletas emitidas con el código actual.');
  if (e.status === 'published') {
    if (f.pulep_code === null) v.err('pulepCode', 'Un evento publicado debe conservar su código PULEP.');
    if (f.show_type === null) v.err('showType', 'Un evento publicado debe tener tipo de espectáculo.');
  }
  v.done();
  const keys = Object.keys(f);
  if (!keys.length) return e;
  run(`UPDATE events SET ${keys.map(k => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...keys.map(k => f[k]), nowIso(), e.id);
  audit(ctx, 'event.updated', 'event', e.id, f);
  emitEventChange(e.id, 'event');
  return one('SELECT * FROM events WHERE id = ?', e.id);
}

export function publishIssues(e, tts = all('SELECT * FROM ticket_types WHERE event_id = ?', e.id)) {
  const issues = [];
  if (!e.pulep_code) issues.push({ field: 'pulepCode', message: 'Falta el código PULEP. Es obligatorio para vender boletas de espectáculos públicos.' });
  else if (!config.pulepPattern.test(e.pulep_code)) issues.push({ field: 'pulepCode', message: 'El código PULEP no tiene el formato esperado.' });
  if (!e.show_type) issues.push({ field: 'showType', message: 'Falta el tipo de espectáculo. Define si aplica la contribución parafiscal.' });
  if (!e.venue) issues.push({ field: 'venue', message: 'Falta el lugar.' });
  if (!e.city) issues.push({ field: 'city', message: 'Falta la ciudad.' });
  if (e.starts_at <= nowIso()) issues.push({ field: 'startsAt', message: 'La fecha del evento ya pasó.' });
  if (e.ends_at && e.ends_at < e.starts_at) issues.push({ field: 'endsAt', message: 'La hora de fin es anterior al inicio.' });
  if (e.sales_end && e.sales_end > (e.ends_at || e.starts_at)) issues.push({ field: 'salesEnd', message: 'La venta no puede cerrar después del evento.' });
  if (!tts.some(t => t.active && t.capacity > 0)) issues.push({ field: 'ticketTypes', message: 'Agrega al menos un tipo de entrada con cupo.' });
  for (const t of tts) if (t.sales_start && t.sales_end && t.sales_end <= t.sales_start) issues.push({ field: `ticketTypes.${t.id}`, message: `${t.name}: la venta cierra antes de abrir.` });
  if (parafiscalInfo(e).uvt.provisional) issues.push({ field: 'uvt', severity: 'warning', message: `La UVT del año del evento aún no está configurada; se usa la de ${parafiscalInfo(e).uvt.year}. Configura UVT_${new Date(e.starts_at).getUTCFullYear()} cuando la DIAN la publique.` });
  return issues;
}

export function publishEvent(ctx, e) {
  if (e.status === 'published') return e;
  if (e.status !== 'draft') fail(409, 'event_closed', 'Solo se publican eventos en borrador.');
  const blocking = publishIssues(e).filter(i => i.severity !== 'warning');
  if (blocking.length) fail(422, 'publish_blocked', 'El evento no se puede publicar todavía.', blocking);
  run(`UPDATE events SET status = 'published', published_at = ?, updated_at = ? WHERE id = ?`, nowIso(), nowIso(), e.id);
  audit(ctx, 'event.published', 'event', e.id);
  return one('SELECT * FROM events WHERE id = ?', e.id);
}

export function deleteEvent(ctx, e) {
  if (e.status !== 'draft') fail(409, 'not_draft', 'Solo se pueden borrar eventos en borrador. Para uno publicado, cancélalo.');
  if (one('SELECT 1 FROM orders WHERE event_id = ?', e.id)) fail(409, 'has_orders', 'El evento tiene órdenes; no se puede borrar.');
  run('DELETE FROM events WHERE id = ?', e.id);
  audit(ctx, 'event.deleted', 'event', e.id, { name: e.name });
}

/* ---------- Tipos de entrada ---------- */
function readTicketType(v, { creating }) {
  const f = {};
  const put = (k, val) => { if (val !== undefined) f[k] = val; };
  put('name', v.str('name', { required: creating, max: 80 }));
  put('description', v.str('description', { max: 500 }));
  put('price', v.int('price', { required: creating, min: 0, max: 100_000_000 }));
  put('capacity', v.int('capacity', { required: creating, min: 0, max: 1_000_000 }));
  put('sales_start', v.date('salesStart'));
  put('sales_end', v.date('salesEnd'));
  const img = v.str('imageUrl', { max: 2000 });
  if (img !== undefined) { f.image_url = img || null; if (img && !/^(https?:\/\/|data:image\/)/.test(img)) v.err('imageUrl', 'Usa una URL https o una imagen en data URL.'); }
  put('max_per_order', v.int('maxPerOrder', { min: 1, max: config.maxTicketsPerOrder }));
  put('sort', v.int('sort', { min: 0, max: 1000 }));
  const active = v.bool('active');
  if (active !== undefined) f.active = active ? 1 : 0;
  if (f.sales_start && f.sales_end && f.sales_end <= f.sales_start) v.err('salesEnd', 'La venta debe cerrar después de abrir.');
  return f;
}

export function createTicketType(ctx, e, body) {
  if (['cancelled', 'completed'].includes(e.status)) fail(409, 'event_closed', 'El evento ya no admite cambios.');
  const v = new V(body); const f = readTicketType(v, { creating: true }); v.done();
  const tid = id('tt');
  const sort = f.sort ?? (one('SELECT COALESCE(MAX(sort), -1) + 1 AS s FROM ticket_types WHERE event_id = ?', e.id).s);
  run(`INSERT INTO ticket_types (id, event_id, org_id, name, description, price, capacity, sales_start, sales_end, image_url, max_per_order, sort, active, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, tid, e.id, e.org_id, f.name, f.description ?? null, f.price, f.capacity, f.sales_start ?? null, f.sales_end ?? null,
    f.image_url ?? null, f.max_per_order ?? config.maxTicketsPerOrder, sort, f.active ?? 1, nowIso());
  audit(ctx, 'ticket_type.created', 'ticket_type', tid, { name: f.name, price: f.price, capacity: f.capacity });
  emitEventChange(e.id, 'inventory');
  return one('SELECT * FROM ticket_types WHERE id = ?', tid);
}

export function updateTicketType(ctx, e, ttId, body) {
  const tt = one('SELECT * FROM ticket_types WHERE id = ? AND event_id = ?', ttId, e.id);
  if (!tt) notFound('El tipo de entrada');
  const v = new V(body); const f = readTicketType(v, { creating: false });
  if (f.capacity !== undefined && f.capacity < tt.sold + tt.held) v.err('capacity', `No puede ser menor a ${tt.sold + tt.held} (vendidas ${tt.sold}, apartadas ${tt.held}).`);
  v.done();
  const keys = Object.keys(f);
  if (!keys.length) return tt;
  // Condición en el WHERE: si una venta entra entre la lectura y la escritura, el CHECK de la tabla frena el cambio.
  run(`UPDATE ticket_types SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map(k => f[k]), tt.id);
  audit(ctx, 'ticket_type.updated', 'ticket_type', tt.id, f);
  emitEventChange(e.id, 'inventory');
  return one('SELECT * FROM ticket_types WHERE id = ?', tt.id);
}

export function deleteTicketType(ctx, e, ttId) {
  const r = run('DELETE FROM ticket_types WHERE id = ? AND event_id = ? AND sold = 0 AND held = 0', ttId, e.id);
  if (!r.changes) {
    if (!one('SELECT 1 FROM ticket_types WHERE id = ? AND event_id = ?', ttId, e.id)) notFound('El tipo de entrada');
    fail(409, 'has_sales', 'Este tipo de entrada tiene boletas vendidas o apartadas. Desactívalo en lugar de borrarlo.');
  }
  audit(ctx, 'ticket_type.deleted', 'ticket_type', ttId);
  emitEventChange(e.id, 'inventory');
}

/* ---------- Códigos promocionales ---------- */
export function serializePromo(p) {
  return { id: p.id, code: p.code, kind: p.kind, value: p.value, ticketTypeIds: json(p.ticket_type_ids), maxUses: p.max_uses, uses: p.uses, reserved: p.held_uses, startsAt: p.starts_at, endsAt: p.ends_at, active: !!p.active, exhausted: p.max_uses != null && p.uses >= p.max_uses };
}
function readPromo(v, e, { creating }) {
  const f = {};
  const put = (k, val) => { if (val !== undefined) f[k] = val; };
  const code = v.str('code', { required: creating, min: 3, max: 30, pattern: /^[A-Za-z0-9_-]+$/, msg: 'Usa solo letras, números, guion o guion bajo.' });
  if (code !== undefined) f.code = code.toUpperCase();
  put('kind', v.oneOf('kind', ['percent', 'fixed'], { required: creating }));
  put('value', v.int('value', { required: creating, min: 1 }));
  if ((f.kind ?? 'percent') === 'percent' && f.value > 100) v.err('value', 'Un porcentaje no puede pasar de 100.');
  put('max_uses', v.int('maxUses', { min: 1 }));
  put('starts_at', v.date('startsAt'));
  put('ends_at', v.date('endsAt'));
  const active = v.bool('active'); if (active !== undefined) f.active = active ? 1 : 0;
  if (v.has('ticketTypeIds')) {
    const ids = v.src.ticketTypeIds;
    if (ids === null || (Array.isArray(ids) && !ids.length)) f.ticket_type_ids = null;
    else if (!Array.isArray(ids)) v.err('ticketTypeIds', 'Debe ser una lista de IDs.');
    else {
      const valid = new Set(all('SELECT id FROM ticket_types WHERE event_id = ?', e.id).map(t => t.id));
      if (ids.some(x => !valid.has(x))) v.err('ticketTypeIds', 'Hay tipos de entrada que no son de este evento.');
      f.ticket_type_ids = JSON.stringify(ids);
    }
  }
  return f;
}
export function createPromo(ctx, e, body) {
  const v = new V(body); const f = readPromo(v, e, { creating: true }); v.done();
  if (one('SELECT 1 FROM promo_codes WHERE event_id = ? AND code = ?', e.id, f.code)) fail(409, 'code_taken', `Ya existe el código ${f.code} en este evento.`);
  const pid = id('promo');
  run(`INSERT INTO promo_codes (id, event_id, org_id, code, kind, value, ticket_type_ids, max_uses, starts_at, ends_at, active, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    pid, e.id, e.org_id, f.code, f.kind, f.value, f.ticket_type_ids ?? null, f.max_uses ?? null, f.starts_at ?? null, f.ends_at ?? null, f.active ?? 1, nowIso());
  audit(ctx, 'promo.created', 'promo_code', pid, { code: f.code });
  return one('SELECT * FROM promo_codes WHERE id = ?', pid);
}
export function updatePromo(ctx, e, promoId, body) {
  const p = one('SELECT * FROM promo_codes WHERE id = ? AND event_id = ?', promoId, e.id);
  if (!p) notFound('El código');
  const v = new V(body); const f = readPromo(v, e, { creating: false });
  if (f.code && f.code !== p.code && p.uses) v.err('code', 'No se puede renombrar un código que ya se usó.');
  if (f.max_uses !== undefined && f.max_uses < p.uses + p.held_uses) v.err('maxUses', `No puede ser menor a ${p.uses + p.held_uses} (usados y reservados).`);
  v.done();
  const keys = Object.keys(f);
  if (keys.length) run(`UPDATE promo_codes SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map(k => f[k]), p.id);
  audit(ctx, 'promo.updated', 'promo_code', p.id, f);
  return one('SELECT * FROM promo_codes WHERE id = ?', p.id);
}
export function deletePromo(ctx, e, promoId) {
  const p = one('SELECT * FROM promo_codes WHERE id = ? AND event_id = ?', promoId, e.id);
  if (!p) notFound('El código');
  if (p.uses || p.held_uses) run('UPDATE promo_codes SET active = 0 WHERE id = ?', p.id); // conserva el historial
  else run('DELETE FROM promo_codes WHERE id = ?', p.id);
  audit(ctx, 'promo.deleted', 'promo_code', p.id);
}

/** Verifica que un código sirva ahora (sin reservarlo). */
export function findUsablePromo(eventId, code) {
  if (!code) return null;
  const p = one('SELECT * FROM promo_codes WHERE event_id = ? AND code = ?', eventId, String(code).trim().toUpperCase());
  const at = nowIso();
  if (!p || !p.active) fail(422, 'promo_invalid', `El código ${String(code).toUpperCase()} no existe para este evento.`);
  if (p.starts_at && at < p.starts_at) fail(422, 'promo_not_started', 'El código todavía no está activo.');
  if (p.ends_at && at > p.ends_at) fail(422, 'promo_expired', 'El código ya venció.');
  if (p.max_uses != null && p.uses + p.held_uses >= p.max_uses) fail(422, 'promo_exhausted', 'El código ya alcanzó su límite de usos.');
  return p;
}

/* ---------- Formulario de registro ---------- */
const FIELD_TYPES = ['text', 'number', 'email', 'select', 'boolean', 'date'];
export function setForm(ctx, e, body) {
  const v = new V(body);
  const mode = v.oneOf('mode', ['basic', 'custom'], { required: true });
  let cfg = {};
  if (mode === 'custom') {
    cfg = { requireDocument: v.bool('requireDocument', { def: true }), requireAge: v.bool('requireAge', { def: false }), extraFields: [] };
    const fields = body.extraFields ?? [];
    if (!Array.isArray(fields) || fields.length > 20) v.err('extraFields', 'Máximo 20 preguntas extra.');
    else fields.forEach((fd, i) => {
      const fv = new V(fd, `extraFields.${i}.`);
      const label = fv.str('label', { required: true, max: 140 });
      const type = fv.oneOf('type', FIELD_TYPES, { required: true });
      const key = slugify(fd.key || label || `campo-${i}`).replace(/-/g, '_') || `campo_${i}`;
      const options = type === 'select' ? (Array.isArray(fd.options) && fd.options.length ? fd.options.map(String).slice(0, 50) : (fv.err('options', 'Una lista necesita al menos una opción.'), [])) : undefined;
      Object.assign(v.errors, fv.errors);
      cfg.extraFields.push({ key, label, type, required: !!fd.required, ...(options ? { options } : {}) });
    });
    const keys = cfg.extraFields.map(f => f.key);
    if (new Set(keys).size !== keys.length) v.err('extraFields', 'Hay dos preguntas con la misma clave.');
  }
  v.done();
  run('UPDATE events SET form_mode = ?, form_config = ?, updated_at = ? WHERE id = ?', mode, JSON.stringify(cfg), nowIso(), e.id);
  audit(ctx, 'event.form_updated', 'event', e.id, { mode });
  return one('SELECT * FROM events WHERE id = ?', e.id);
}

/* ---------- Reglas de reembolso ---------- */
export function setRefundPolicy(ctx, e, body) {
  const v = new V(body);
  const type = v.oneOf('type', ['none', 'before_event'], { required: true });
  let policy = { type: 'none' };
  if (type === 'before_event') {
    policy = {
      type,
      hoursBefore: v.int('hoursBefore', { required: true, min: 1, max: 24 * 365 }),
      penaltyPct: v.int('penaltyPct', { min: 0, max: 100, def: 0 }),
      refundServiceFee: v.bool('refundServiceFee', { def: false }),
    };
  }
  v.done();
  run('UPDATE events SET refund_policy = ?, updated_at = ? WHERE id = ?', JSON.stringify(policy), nowIso(), e.id);
  audit(ctx, 'event.refund_policy_updated', 'event', e.id, policy);
  return one('SELECT * FROM events WHERE id = ?', e.id);
}

export const withTx = fn => (...a) => tx(() => fn(...a));
