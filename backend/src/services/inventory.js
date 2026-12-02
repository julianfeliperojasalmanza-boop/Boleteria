import { one, all, run, tx } from '../db.js';
import { config } from '../config.js';
import { id, nowIso, emitEventChange } from '../lib/util.js';
import { addMinutes } from '../lib/dates.js';
import { fail } from '../lib/http.js';
import { priceCart } from '../lib/pricing.js';
import { ticketTypeStatus, findUsablePromo } from './events.js';

/**
 * Apartados (holds) con vencimiento. Cada tipo de entrada guarda contadores `sold` y `held`;
 * apartar es un UPDATE condicional atómico:
 *   UPDATE ticket_types SET held = held + :n WHERE id = :id AND sold + held + :n <= capacity
 * Si no cambia ninguna fila, no hay cupo y toda la transacción se revierte. Además la tabla
 * tiene CHECK (sold + held <= capacity), así que ni un error de código puede sobrevender.
 */

export function releaseHold(h, status = 'released') {
  return tx(() => {
    const r = run(`UPDATE holds SET status = ? WHERE id = ? AND status = 'active'`, status, h.id);
    if (!r.changes) return false;
    for (const it of all('SELECT * FROM hold_items WHERE hold_id = ?', h.id)) {
      run('UPDATE ticket_types SET held = held - ? WHERE id = ?', it.qty, it.ticket_type_id);
    }
    if (h.promo_code_id) run('UPDATE promo_codes SET held_uses = held_uses - 1 WHERE id = ? AND held_uses > 0', h.promo_code_id);
    run(`UPDATE orders SET status = 'expired', updated_at = ? WHERE hold_id = ? AND status = 'pending_payment'`, nowIso(), h.id);
    run(`UPDATE payments SET status = 'voided', updated_at = ? WHERE status = 'created' AND order_id IN (SELECT id FROM orders WHERE hold_id = ?)`, nowIso(), h.id);
    emitEventChange(h.event_id, 'inventory');
    return true;
  });
}

/** Libera los apartados vencidos. Corre cada 30 s y también antes de cada nuevo apartado. */
export function releaseExpiredHolds(eventId = null) {
  const at = nowIso();
  const rows = eventId
    ? all(`SELECT * FROM holds WHERE status = 'active' AND expires_at <= ? AND event_id = ?`, at, eventId)
    : all(`SELECT * FROM holds WHERE status = 'active' AND expires_at <= ? LIMIT 1000`, at);
  let n = 0;
  for (const h of rows) if (releaseHold(h, 'expired')) n++;
  return n;
}

function normalizeItems(items) {
  if (!Array.isArray(items) || !items.length) fail(422, 'validation_failed', 'Elige al menos una boleta.', { items: 'Lista vacía.' });
  const merged = new Map();
  for (const [i, it] of items.entries()) {
    const qty = Number(it?.qty);
    if (!it?.ticketTypeId || !Number.isInteger(qty) || qty < 1) fail(422, 'validation_failed', 'Cada boleta necesita ticketTypeId y una cantidad entera mayor a 0.', { [`items.${i}`]: 'Inválido.' });
    merged.set(it.ticketTypeId, (merged.get(it.ticketTypeId) || 0) + qty);
  }
  const total = [...merged.values()].reduce((a, b) => a + b, 0);
  if (total > config.maxTicketsPerOrder) fail(422, 'too_many_tickets', `Máximo ${config.maxTicketsPerOrder} boletas por compra.`);
  return [...merged].map(([ticketTypeId, qty]) => ({ ticketTypeId, qty }));
}

export function resolvePromoter(event, ref) {
  if (!ref) return null;
  return one(`SELECT * FROM promoters WHERE org_id = ? AND ref = ? AND active = 1 AND (event_id IS NULL OR event_id = ?)`, event.org_id, String(ref).toLowerCase(), event.id);
}

/** Cotiza sin apartar (para mostrar el desglose antes de pagar). */
export function quote({ event, org, items, promoCode }) {
  const norm = normalizeItems(items);
  const tts = norm.map(it => {
    const tt = one('SELECT * FROM ticket_types WHERE id = ? AND event_id = ? AND active = 1', it.ticketTypeId, event.id);
    if (!tt) fail(422, 'ticket_type_invalid', 'Uno de los tipos de entrada no existe en este evento.');
    return { ticketType: tt, qty: it.qty };
  });
  let promo = null, promoError = null;
  if (promoCode) { try { promo = findUsablePromo(event.id, promoCode); } catch (e) { promoError = { code: e.code, message: e.message }; } }
  const pricing = priceCart({ event, org, items: tts, promo });
  if (promoError) pricing.promo = { code: String(promoCode).toUpperCase(), applied: false, reason: promoError.message };
  return pricing;
}

export function createHold({ event, org, items, promoCode, ref }) {
  if (event.status !== 'published') fail(409, 'not_on_sale', event.status === 'cancelled' ? 'El evento fue cancelado.' : 'El evento no está a la venta.');
  const at = nowIso();
  if (event.sales_start && at < event.sales_start) fail(409, 'sales_not_started', 'La venta todavía no abre.');
  if (at > (event.sales_end || event.starts_at)) fail(409, 'sales_ended', 'La venta ya cerró.');
  const norm = normalizeItems(items);
  releaseExpiredHolds(event.id);

  return tx(() => {
    const lines = [];
    for (const it of norm) {
      const tt = one('SELECT * FROM ticket_types WHERE id = ? AND event_id = ?', it.ticketTypeId, event.id);
      if (!tt || !tt.active) fail(422, 'ticket_type_invalid', 'Uno de los tipos de entrada no existe en este evento.');
      const st = ticketTypeStatus(tt, event, at);
      if (st === 'not_started') fail(409, 'sales_not_started', `La venta de ${tt.name} todavía no abre.`);
      if (st === 'ended') fail(409, 'sales_ended', `La venta de ${tt.name} ya cerró.`);
      if (it.qty > tt.max_per_order) fail(422, 'too_many_tickets', `Máximo ${tt.max_per_order} boletas de ${tt.name} por compra.`);
      const r = run('UPDATE ticket_types SET held = held + ? WHERE id = ? AND sold + held + ? <= capacity', it.qty, tt.id, it.qty);
      if (!r.changes) {
        const left = Math.max(0, tt.capacity - tt.sold - tt.held);
        fail(409, 'sold_out', left ? `Solo quedan ${left} boletas de ${tt.name}.` : `${tt.name} está agotado.`, { ticketTypeId: tt.id, available: left });
      }
      lines.push({ ticketType: tt, qty: it.qty });
    }
    let promo = null;
    if (promoCode) {
      promo = findUsablePromo(event.id, promoCode);
      const r = run('UPDATE promo_codes SET held_uses = held_uses + 1 WHERE id = ? AND (max_uses IS NULL OR uses + held_uses < max_uses)', promo.id);
      if (!r.changes) fail(409, 'promo_exhausted', 'El código ya alcanzó su límite de usos.');
    }
    const promoter = resolvePromoter(event, ref);
    const hid = id('hold');
    const expiresAt = addMinutes(at, config.holdTtlMin);
    run(`INSERT INTO holds (id, event_id, org_id, status, expires_at, promo_code_id, promoter_id, created_at) VALUES (?,?,?,?,?,?,?,?)`,
      hid, event.id, event.org_id, 'active', expiresAt, promo?.id ?? null, promoter?.id ?? null, at);
    for (const l of lines) run('INSERT INTO hold_items (hold_id, ticket_type_id, qty) VALUES (?,?,?)', hid, l.ticketType.id, l.qty);
    emitEventChange(event.id, 'inventory');
    const pricing = priceCart({ event, org, items: lines.map(l => ({ ...l, ticketType: { ...l.ticketType } })), promo });
    return { id: hid, expiresAt, ttlSeconds: config.holdTtlMin * 60, promoter: promoter ? { ref: promoter.ref } : null, pricing };
  });
}

export function getActiveHold(holdId) {
  const h = one('SELECT * FROM holds WHERE id = ?', holdId);
  if (!h) fail(404, 'hold_not_found', 'El apartado no existe.');
  if (h.status !== 'active' || h.expires_at <= nowIso()) {
    if (h.status === 'active') releaseHold(h, 'expired');
    fail(410, 'hold_expired', 'Se acabó el tiempo para completar la compra. Vuelve a elegir tus boletas.');
  }
  return h;
}
