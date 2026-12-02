import { one, all, run, tx } from '../db.js';
import { id, nowIso, json, emitEventChange } from '../lib/util.js';
import { fail } from '../lib/http.js';
import { provider } from './payments.js';
import { postRefund } from './finance.js';
import { queueEmail } from './email.js';
import { enqueue } from './jobs.js';
import { releaseHold } from './inventory.js';
import { audit } from './audit.js';

/**
 * Tipos de reembolso:
 *  policy        lo pide el comprador dentro de la regla del evento (puede tener penalidad y
 *                devolver o no el cargo por servicio).
 *  manual        lo emite Owner/Admin; decide si incluye el cargo por servicio.
 *  cancellation  el evento se canceló: siempre total, incluido el cargo por servicio.
 *  unfulfillable el pago llegó sin cupo: total.
 *  chargeback    contracargo del banco: total, sin llamar a la pasarela (el dinero ya salió).
 */

export function refundPolicy(event) { return json(event.refund_policy, { type: 'none' }); }

/** ¿Puede el comprador pedir reembolso ahora? */
export function evaluatePolicy(event, at = nowIso()) {
  const p = refundPolicy(event);
  if (event.status === 'cancelled') return { allowed: false, reason: 'El evento fue cancelado: el reembolso total es automático.' };
  if (p.type !== 'before_event') return { allowed: false, reason: 'Este evento no admite reembolsos por solicitud del comprador.' };
  const deadline = new Date(Date.parse(event.starts_at) - p.hoursBefore * 3600e3).toISOString();
  if (at > deadline) return { allowed: false, reason: `El plazo para pedir reembolso venció (hasta ${p.hoursBefore} horas antes del evento).`, deadline };
  return { allowed: true, deadline, penaltyPct: p.penaltyPct || 0, refundServiceFee: !!p.refundServiceFee };
}

function ticketAmounts(t, { penaltyPct = 0, includeFee }) {
  const face = Math.round(t.face_net * (100 - penaltyPct) / 100);
  const parafiscal = t.face_net ? Math.round(t.parafiscal * face / t.face_net) : 0;
  return { face, parafiscal, fee: includeFee ? t.fee_total : 0, feeNet: includeFee ? t.fee_net : 0, feeIva: includeFee ? t.fee_iva : 0 };
}

/**
 * Crea un reembolso dentro de la transacción actual: anula las boletas, devuelve el cupo,
 * registra el movimiento contable y encola el envío a la pasarela.
 */
export function createRefund({ order, kind, ticketIds = null, full = false, includeFee, penaltyPct = 0, reason = null, requestedBy = null, silentTickets = false }) {
  return tx(() => {
    const event = one('SELECT * FROM events WHERE id = ?', order.event_id);
    const feeIncluded = includeFee ?? ['cancellation', 'unfulfillable', 'chargeback'].includes(kind);
    let tickets = all(`SELECT * FROM tickets WHERE order_id = ? AND status = 'valid'`, order.id);
    if (ticketIds) {
      const set = new Set(ticketIds);
      tickets = tickets.filter(t => set.has(t.id));
      if (tickets.length !== set.size) fail(409, 'ticket_not_refundable', 'Alguna boleta no existe en la orden o ya fue reembolsada.');
    }
    const used = tickets.filter(t => t.checked_in_at);
    if (used.length && !['cancellation', 'chargeback'].includes(kind)) fail(409, 'ticket_used', `La boleta ${used[0].code} ya se usó en la entrada.`);

    let amounts;
    if (tickets.length) {
      amounts = tickets.reduce((a, t) => {
        const x = ticketAmounts(t, { penaltyPct, includeFee: feeIncluded });
        return { face: a.face + x.face, parafiscal: a.parafiscal + x.parafiscal, fee: a.fee + x.fee, feeNet: a.feeNet + x.feeNet, feeIva: a.feeIva + x.feeIva };
      }, { face: 0, parafiscal: 0, fee: 0, feeNet: 0, feeIva: 0 });
    } else if (full) {
      // Orden sin boletas emitidas (pago sin cupo): se devuelve lo que falte por devolver.
      const prev = one(`SELECT COALESCE(SUM(amount_face),0) f, COALESCE(SUM(amount_fee),0) fe, COALESCE(SUM(fee_net),0) fn, COALESCE(SUM(fee_iva),0) fi, COALESCE(SUM(parafiscal),0) p
                        FROM refunds WHERE order_id = ? AND status != 'failed'`, order.id);
      amounts = { face: order.face_net - prev.f, fee: order.fee_total - prev.fe, feeNet: order.fee_net - prev.fn, feeIva: order.fee_iva - prev.fi, parafiscal: order.parafiscal - prev.p };
    } else fail(409, 'nothing_to_refund', 'La orden no tiene boletas vigentes para reembolsar.');

    const total = amounts.face + amounts.fee;
    if (total <= 0 && tickets.length === 0) fail(409, 'nothing_to_refund', 'No hay nada por reembolsar.');
    const rid = id('rfd');
    const ts = nowIso();
    run(`INSERT INTO refunds (id, order_id, org_id, event_id, kind, amount_face, amount_fee, fee_net, fee_iva, parafiscal, total, status, reason, requested_by, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, rid, order.id, order.org_id, order.event_id, kind, amounts.face, amounts.fee, amounts.feeNet, amounts.feeIva, amounts.parafiscal, total,
      kind === 'chargeback' ? 'succeeded' : 'pending', reason, requestedBy, ts);

    for (const t of tickets) {
      const x = ticketAmounts(t, { penaltyPct, includeFee: feeIncluded });
      run('INSERT INTO refund_items (refund_id, ticket_id, face, fee) VALUES (?,?,?,?)', rid, t.id, x.face, x.fee);
      run(`UPDATE tickets SET status = ? WHERE id = ?`, kind === 'cancellation' ? 'cancelled' : 'refunded', t.id);
      // Devuelve el cupo para que otra persona pueda comprar (no aplica si el evento se canceló).
      if (event.status === 'published') run('UPDATE ticket_types SET sold = sold - 1 WHERE id = ? AND sold > 0', t.ticket_type_id);
    }
    const remaining = one(`SELECT COUNT(*) AS n FROM tickets WHERE order_id = ? AND status = 'valid'`, order.id).n;
    run(`UPDATE orders SET status = ?, updated_at = ? WHERE id = ?`, remaining ? 'partially_refunded' : 'refunded', ts, order.id);

    const refund = one('SELECT * FROM refunds WHERE id = ?', rid);
    postRefund(refund, order);
    if (kind === 'chargeback') run('UPDATE refunds SET completed_at = ? WHERE id = ?', ts, rid);
    else enqueue('process_refund', { refundId: rid }, { maxAttempts: 6, uniqueKey: `refund:${rid}` });
    emitEventChange(order.event_id, 'refund');
    return { ...refund, tickets: silentTickets ? [] : tickets.map(t => t.code) };
  });
}

/** Trabajo: envía el reembolso a la pasarela. */
export async function processRefundJob({ refundId }, job) {
  const r = one('SELECT * FROM refunds WHERE id = ?', refundId);
  if (!r || !['pending', 'processing'].includes(r.status)) return;
  run(`UPDATE refunds SET status = 'processing' WHERE id = ?`, r.id);
  const payment = one(`SELECT * FROM payments WHERE order_id = ? AND status = 'approved' ORDER BY created_at DESC LIMIT 1`, r.order_id);
  try {
    const res = await provider(payment?.provider || 'free').refund({ payment, amount: r.total, refundId: r.id });
    if (res.status === 'succeeded') completeRefund(r.id, res.providerRef);
    else run('UPDATE refunds SET provider_ref = ? WHERE id = ?', res.providerRef, r.id); // se confirma por webhook
  } catch (e) {
    const final = job && job.attempts >= job.max_attempts;
    run(`UPDATE refunds SET status = ?, error = ? WHERE id = ?`, final ? 'failed' : 'pending', String(e.message).slice(0, 500), r.id);
    if (!final) throw e;
  }
}

export function completeRefund(refundId, providerRef) {
  return tx(() => {
    const ch = run(`UPDATE refunds SET status = 'succeeded', provider_ref = COALESCE(?, provider_ref), completed_at = ?, error = NULL WHERE id = ? AND status IN ('pending','processing')`, providerRef ?? null, nowIso(), refundId);
    if (!ch.changes) return false;
    const r = one('SELECT * FROM refunds WHERE id = ?', refundId);
    if (r.kind === 'unfulfillable') return true; // ya se avisó con su propio correo
    const o = one('SELECT * FROM orders WHERE id = ?', r.order_id);
    const e = one('SELECT * FROM events WHERE id = ?', r.event_id);
    const codes = all('SELECT t.code FROM refund_items ri JOIN tickets t ON t.id = ri.ticket_id WHERE ri.refund_id = ?', r.id).map(x => x.code);
    queueEmail({ orgId: r.org_id, eventId: r.event_id, to: o.buyer_email, template: 'refund_issued', dedupeKey: `refund:${r.id}`,
      data: { buyerName: o.buyer_name, orderNumber: o.number, eventName: e.name, total: r.total, face: r.amount_face, fee: r.amount_fee, tickets: codes } });
    return true;
  });
}

export function failRefund(refundId, error) {
  run(`UPDATE refunds SET status = 'failed', error = ? WHERE id = ? AND status IN ('pending','processing')`, error, refundId);
}

/** Reintenta un reembolso fallido (Owner/Admin). */
export function retryRefund(ctx, refundId) {
  const r = one('SELECT * FROM refunds WHERE id = ? AND org_id = ?', refundId, ctx.org.id);
  if (!r) fail(404, 'not_found', 'El reembolso no existe.');
  if (r.status !== 'failed') fail(409, 'not_failed', 'Solo se reintentan reembolsos fallidos.');
  run(`UPDATE refunds SET status = 'pending', error = NULL WHERE id = ?`, r.id);
  enqueue('process_refund', { refundId: r.id }, { maxAttempts: 6 });
  audit(ctx, 'refund.retried', 'refund', r.id);
}

/* ---------- Cancelación de evento ---------- */

/**
 * Cancela el evento y reembolsa a todos el valor total, incluido el cargo por servicio
 * (Estatuto del Consumidor, Ley 1480 de 2011). No depende de la regla de reembolso del evento.
 */
export function cancelEvent(ctx, event, reason) {
  if (event.status === 'cancelled') fail(409, 'already_cancelled', 'El evento ya está cancelado.');
  if (event.status === 'completed') fail(409, 'event_completed', 'El evento ya terminó; usa reembolsos manuales.');
  return tx(() => {
    const ts = nowIso();
    run(`UPDATE events SET status = 'cancelled', cancelled_at = ?, cancel_reason = ?, updated_at = ? WHERE id = ?`, ts, reason ?? null, ts, event.id);
    for (const h of all(`SELECT * FROM holds WHERE event_id = ? AND status = 'active'`, event.id)) releaseHold(h, 'released');
    run(`UPDATE promoters SET active = 0 WHERE event_id = ?`, event.id);
    run(`UPDATE campaigns SET status = 'cancelled' WHERE event_id = ? AND status IN ('draft','scheduled')`, event.id);

    let refunds = 0, amount = 0;
    const orders = all(`SELECT * FROM orders WHERE event_id = ? AND status IN ('paid','partially_refunded')`, event.id);
    for (const o of orders) {
      const hasValid = one(`SELECT 1 FROM tickets WHERE order_id = ? AND status = 'valid'`, o.id);
      if (hasValid) {
        const r = createRefund({ order: o, kind: 'cancellation', reason: reason || 'Evento cancelado', requestedBy: ctx.user?.id });
        refunds++; amount += r.total;
      }
      // Si una orden tenía reembolsos parciales sin cargo, se completa la devolución del cargo por servicio.
      const feeOwed = o.fee_total - one(`SELECT COALESCE(SUM(amount_fee),0) AS s FROM refunds WHERE order_id = ? AND status != 'failed'`, o.id).s;
      if (feeOwed > 0) {
        const r = topUpFeeRefund(o, feeOwed, ctx.user?.id);
        refunds++; amount += r.total;
      }
      queueEmail({ orgId: o.org_id, eventId: event.id, to: o.buyer_email, template: 'event_cancelled', kind: 'transactional', dedupeKey: `cancel:${o.id}`,
        data: { buyerName: o.buyer_name, eventName: event.name, startsAt: event.starts_at, reason } });
    }
    audit(ctx, 'event.cancelled', 'event', event.id, { reason, refunds, amount });
    emitEventChange(event.id, 'event');
    return { refunds, amount, orders: orders.length };
  });
}

function topUpFeeRefund(o, feeOwed, userId) {
  const feeNetOwed = o.fee_net - one(`SELECT COALESCE(SUM(fee_net),0) AS s FROM refunds WHERE order_id = ? AND status != 'failed'`, o.id).s;
  const rid = id('rfd');
  run(`INSERT INTO refunds (id, order_id, org_id, event_id, kind, amount_face, amount_fee, fee_net, fee_iva, parafiscal, total, status, reason, requested_by, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, rid, o.id, o.org_id, o.event_id, 'cancellation', 0, feeOwed, feeNetOwed, feeOwed - feeNetOwed, 0, feeOwed, 'pending', 'Devolución del cargo por servicio por cancelación', userId ?? null, nowIso());
  const r = one('SELECT * FROM refunds WHERE id = ?', rid);
  postRefund(r, o);
  enqueue('process_refund', { refundId: rid }, { maxAttempts: 6, uniqueKey: `refund:${rid}` });
  return r;
}

export function serializeRefund(r) {
  return { id: r.id, orderId: r.order_id, eventId: r.event_id, kind: r.kind, status: r.status, face: r.amount_face, fee: r.amount_fee, feeNet: r.fee_net, feeIva: r.fee_iva, parafiscal: r.parafiscal, total: r.total, reason: r.reason, error: r.error, createdAt: r.created_at, completedAt: r.completed_at };
}
