import { one, all, run, tx } from '../db.js';
import { config } from '../config.js';
import { id, nowIso, json, sum } from '../lib/util.js';
import { nextBusinessDay, addDays } from '../lib/dates.js';
import { fail } from '../lib/http.js';
import { V } from '../lib/validate.js';
import { audit } from './audit.js';
import { queueEmail } from './email.js';

/**
 * Libro contable de doble propósito: cada peso que entra por una venta se reparte en tres
 * cubetas, y cada reembolso, liquidación o anticipo resta de la cubeta que corresponde.
 *
 *  organizer  valor de las boletas menos la parafiscal retenida. Una parte (holdback) queda
 *             retenida hasta `fin del evento + 2 días`; el resto se libera el siguiente día hábil (T+1).
 *  platform   base del cargo por servicio (ingreso de la plataforma) y comisiones de anticipo.
 *  tax        IVA del cargo por servicio y parafiscal 10 % retenida (Ley 1493: el operador de
 *             boletería actúa como agente de retención). Se paga a la DIAN / Mincultura.
 *
 * El saldo disponible del organizador es la suma de sus movimientos con `available_at <= ahora`.
 */

function entry({ orgId, eventId = null, orderId = null, refundId = null, payoutId = null, bucket, type, amount, availableAt = nowIso(), memo = null }) {
  if (!amount) return;
  run(`INSERT INTO ledger_entries (id, org_id, event_id, order_id, refund_id, payout_id, bucket, type, amount, available_at, memo, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, id('led'), orgId, eventId, orderId, refundId, payoutId, bucket, type, amount, availableAt, memo, nowIso());
}

export const holdbackReleaseAt = event => addDays(event.ends_at || event.starts_at, config.finance.holdbackReleaseDays);

/** Registra la venta de una orden pagada. */
export function postSale(order, event, org) {
  const organizerNet = order.face_net - order.parafiscal;
  const holdback = Math.round(organizerNet * org.holdback_pct);
  const base = { orgId: order.org_id, eventId: order.event_id, orderId: order.id };
  entry({ ...base, bucket: 'organizer', type: 'sale', amount: organizerNet - holdback, availableAt: nextBusinessDay(order.paid_at), memo: `Orden ${order.number}` });
  entry({ ...base, bucket: 'organizer', type: 'sale_holdback', amount: holdback, availableAt: holdbackReleaseAt(event), memo: `Retención ${Math.round(org.holdback_pct * 100)} % orden ${order.number}` });
  entry({ ...base, bucket: 'platform', type: 'service_fee', amount: order.fee_net });
  entry({ ...base, bucket: 'tax', type: 'fee_iva', amount: order.fee_iva });
  entry({ ...base, bucket: 'tax', type: 'parafiscal', amount: order.parafiscal });
}

/** Registra un reembolso: resta de inmediato para que ese dinero no se pueda liquidar. */
export function postRefund(refund, order) {
  const base = { orgId: refund.org_id, eventId: refund.event_id, orderId: refund.order_id, refundId: refund.id };
  const memo = `Reembolso orden ${order.number}`;
  entry({ ...base, bucket: 'organizer', type: 'refund', amount: -(refund.amount_face - refund.parafiscal), memo });
  entry({ ...base, bucket: 'tax', type: 'parafiscal_refund', amount: -refund.parafiscal, memo });
  entry({ ...base, bucket: 'platform', type: 'service_fee_refund', amount: -refund.fee_net, memo });
  entry({ ...base, bucket: 'tax', type: 'fee_iva_refund', amount: -refund.fee_iva, memo });
}

/* ---------- Saldos ---------- */
export function balances(orgId, eventId = null) {
  const at = nowIso();
  const where = eventId ? 'org_id = ? AND event_id = ?' : 'org_id = ?';
  const p = eventId ? [orgId, eventId] : [orgId];
  const q = (extra, ...xp) => one(`SELECT COALESCE(SUM(amount),0) AS s FROM ledger_entries WHERE ${where} AND bucket = 'organizer' ${extra}`, ...p, ...xp).s;
  const available = q('AND available_at <= ?', at);
  const pending = q('AND available_at > ?', at);
  const holdback = q(`AND available_at > ? AND type = 'sale_holdback'`, at);
  const gross = one(`SELECT COALESCE(SUM(face_net),0) AS face, COALESCE(SUM(fee_total),0) AS fee, COALESCE(SUM(parafiscal),0) AS para, COUNT(*) AS n
                     FROM orders WHERE ${where} AND status IN ('paid','partially_refunded','refunded')`, ...p);
  const refunded = one(`SELECT COALESCE(SUM(total),0) AS s FROM refunds WHERE ${where} AND status IN ('pending','processing','succeeded')`, ...p).s;
  const paidOut = one(`SELECT COALESCE(SUM(amount),0) AS s FROM payouts WHERE ${where} AND status IN ('processing','paid')`, ...p).s;
  const advancesOutstanding = one(`SELECT COALESCE(-SUM(amount),0) AS s FROM ledger_entries WHERE ${where} AND type = 'advance_recoup' AND available_at > ?`, ...p, at).s;
  const nextRelease = one(`SELECT available_at AS a, SUM(amount) AS s FROM ledger_entries WHERE ${where} AND bucket = 'organizer' AND available_at > ? GROUP BY available_at ORDER BY available_at LIMIT 1`, ...p, at);
  return {
    currency: 'COP',
    available,                      // se puede liquidar ya
    pending: pending - holdback,    // ventas que se liberan el siguiente día hábil (T+1)
    holdback,                       // retenido hasta fin del evento + días configurados
    advancesOutstanding,            // anticipos que se descontarán de lo pendiente
    paidOut,
    nextRelease: nextRelease ? { at: nextRelease.a, amount: nextRelease.s } : null,
    gross: { orders: gross.n, faceValue: gross.face, serviceFee: gross.fee, parafiscalWithheld: gross.para, refunded },
  };
}

export function ledger(orgId, { eventId, limit = 500 } = {}) {
  const rows = eventId
    ? all('SELECT * FROM ledger_entries WHERE org_id = ? AND event_id = ? ORDER BY created_at DESC, id LIMIT ?', orgId, eventId, limit)
    : all('SELECT * FROM ledger_entries WHERE org_id = ? ORDER BY created_at DESC, id LIMIT ?', orgId, limit);
  return rows.map(r => ({ id: r.id, bucket: r.bucket, type: r.type, amount: r.amount, availableAt: r.available_at, eventId: r.event_id, orderId: r.order_id, refundId: r.refund_id, payoutId: r.payout_id, memo: r.memo, createdAt: r.created_at }));
}

/* ---------- Configuración de pagos (solo Owner) ---------- */
export function serializeFinanceSettings(org) {
  const bank = json(org.bank_account);
  return {
    payoutMode: org.payout_mode, holdbackPct: org.holdback_pct, feePct: org.fee_pct, feeFixed: org.fee_fixed,
    riskTier: org.risk_tier, kycStatus: org.kyc_status, payoutsPaused: !!org.payouts_paused,
    advanceLimitPct: config.finance.advanceTiers[org.risk_tier] ?? 0, advanceFeePct: config.finance.advanceFeePct,
    minPayout: config.finance.minPayout,
    bankAccount: bank ? { bank: bank.bank, type: bank.type, last4: String(bank.number).slice(-4), holder: bank.holder } : null,
  };
}

export function updateFinanceSettings(ctx, body) {
  const v = new V(body);
  const mode = v.oneOf('payoutMode', ['t1', 'manual']);
  let bank;
  if (body.bankAccount !== undefined) {
    const bv = new V(body.bankAccount || {}, 'bankAccount.');
    bank = {
      bank: bv.str('bank', { required: true, max: 80 }),
      type: bv.oneOf('type', ['ahorros', 'corriente'], { required: true }),
      number: bv.str('number', { required: true, pattern: /^\d{6,20}$/, msg: 'Solo números, entre 6 y 20 dígitos.' }),
      holder: bv.str('holder', { required: true, max: 140 }),
      holderDoc: bv.str('holderDoc', { required: true, max: 20 }),
    };
    Object.assign(v.errors, bv.errors);
  }
  v.done();
  if (mode) run('UPDATE organizations SET payout_mode = ? WHERE id = ?', mode, ctx.org.id);
  if (bank) run('UPDATE organizations SET bank_account = ? WHERE id = ?', JSON.stringify(bank), ctx.org.id);
  audit(ctx, 'finance.settings_updated', 'organization', ctx.org.id, { payoutMode: mode, bankChanged: !!bank });
  return serializeFinanceSettings(one('SELECT * FROM organizations WHERE id = ?', ctx.org.id));
}

/* ---------- Liquidaciones ---------- */
function payoutBlockers(org) {
  const b = [];
  if (org.kyc_status !== 'verified') b.push('La verificación de la empresa (KYC) no está aprobada.');
  if (!org.bank_account) b.push('Falta registrar la cuenta bancaria.');
  if (org.payouts_paused) b.push('Los pagos están pausados por revisión de riesgo.');
  return b;
}

function createPayout({ org, eventId = null, kind, amount, fee = 0, userId = null }) {
  const pid = id('pay');
  const bank = json(org.bank_account);
  run(`INSERT INTO payouts (id, org_id, event_id, kind, status, amount, fee, net, bank_snapshot, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    pid, org.id, eventId, kind, 'processing', amount, fee, amount - fee, JSON.stringify({ bank: bank.bank, type: bank.type, last4: String(bank.number).slice(-4) }), userId, nowIso());
  return pid;
}

/** Liquida el saldo disponible. La usa el trabajo T+1 y el botón "Liquidar ahora". */
export function settle(org, { userId = null, eventId = null } = {}) {
  return tx(() => {
    const blockers = payoutBlockers(org);
    if (blockers.length) fail(409, 'payout_blocked', 'No se puede liquidar todavía.', blockers);
    if (one(`SELECT 1 FROM payouts WHERE org_id = ? AND kind = 'settlement' AND status = 'processing'`, org.id)) fail(409, 'payout_in_progress', 'Ya hay una liquidación en proceso.');
    const { available } = balances(org.id);
    if (available < config.finance.minPayout) fail(409, 'below_minimum', `El saldo disponible ($${available.toLocaleString('es-CO')}) es menor al mínimo para liquidar ($${config.finance.minPayout.toLocaleString('es-CO')}).`);
    const pid = createPayout({ org, eventId, kind: 'settlement', amount: available, userId });
    entry({ orgId: org.id, payoutId: pid, bucket: 'organizer', type: 'payout', amount: -available, memo: 'Liquidación' });
    return one('SELECT * FROM payouts WHERE id = ?', pid);
  });
}

/** Trabajo recurrente: organizaciones en T+1 con saldo disponible. */
export function settleDueOrgs() {
  let n = 0;
  for (const org of all(`SELECT * FROM organizations WHERE payout_mode = 't1' AND payouts_paused = 0 AND kyc_status = 'verified' AND bank_account IS NOT NULL`)) {
    try { settle(org); n++; } catch (e) { if (!e.status) throw e; }
  }
  return n;
}

/* ---------- Anticipos ---------- */
export function advanceQuote(org, event) {
  const tierPct = config.finance.advanceTiers[org.risk_tier] ?? 0;
  const at = nowIso();
  // Base: lo que el organizador tiene pendiente de ese evento (aún no liberado), sin anticipos previos.
  const pendingForEvent = one(`SELECT COALESCE(SUM(amount),0) AS s FROM ledger_entries WHERE org_id = ? AND event_id = ? AND bucket = 'organizer' AND available_at > ?`, org.id, event.id, at).s;
  const earned = one(`SELECT COALESCE(SUM(amount),0) AS s FROM ledger_entries WHERE org_id = ? AND event_id = ? AND bucket = 'organizer' AND type IN ('sale','sale_holdback','refund')`, org.id, event.id).s;
  const alreadyAdvanced = one(`SELECT COALESCE(SUM(amount),0) AS s FROM payouts WHERE org_id = ? AND event_id = ? AND kind = 'advance' AND status IN ('processing','paid')`, org.id, event.id).s;
  const limit = Math.max(0, Math.min(Math.floor(earned * tierPct) - alreadyAdvanced, pendingForEvent));
  const reasons = [...payoutBlockers(org)];
  if (tierPct === 0) reasons.push('Tu nivel de riesgo actual no permite anticipos. Se habilitan después de tu primer evento liquidado.');
  if (event.status !== 'published') reasons.push('Solo se anticipa sobre eventos publicados.');
  if (event.starts_at < addDays(at, config.finance.advanceMinDaysBeforeEvent)) reasons.push(`El evento debe empezar en más de ${config.finance.advanceMinDaysBeforeEvent} días.`);
  return { riskTier: org.risk_tier, limitPct: tierPct, earned, alreadyAdvanced, pendingForEvent, maxAmount: reasons.length ? 0 : limit, feePct: config.finance.advanceFeePct, minAmount: config.finance.minPayout, reasons };
}

export function requestAdvance(ctx, event, amount) {
  return tx(() => {
    const org = one('SELECT * FROM organizations WHERE id = ?', ctx.org.id);
    const q = advanceQuote(org, event);
    if (q.reasons.length) fail(409, 'advance_blocked', 'No se puede pedir un anticipo para este evento.', q.reasons);
    if (!Number.isInteger(amount) || amount < config.finance.minPayout) fail(422, 'validation_failed', `El anticipo mínimo es $${config.finance.minPayout.toLocaleString('es-CO')}.`);
    if (amount > q.maxAmount) fail(409, 'advance_limit', `El máximo disponible para anticipo es $${q.maxAmount.toLocaleString('es-CO')}.`, { maxAmount: q.maxAmount });
    const fee = Math.round(amount * config.finance.advanceFeePct);
    const pid = createPayout({ org, eventId: event.id, kind: 'advance', amount, fee, userId: ctx.user.id });
    const base = { orgId: org.id, eventId: event.id, payoutId: pid };
    // Libera ahora `amount` y lo descuenta cuando se libere la retención del evento.
    entry({ ...base, bucket: 'organizer', type: 'advance_release', amount, memo: 'Anticipo' });
    entry({ ...base, bucket: 'organizer', type: 'payout', amount: -amount, memo: 'Anticipo' });
    entry({ ...base, bucket: 'organizer', type: 'advance_recoup', amount: -amount, availableAt: holdbackReleaseAt(event), memo: 'Descuento del anticipo' });
    entry({ ...base, bucket: 'platform', type: 'advance_fee', amount: fee, memo: 'Costo del anticipo' });
    audit(ctx, 'finance.advance_requested', 'payout', pid, { eventId: event.id, amount, fee });
    return one('SELECT * FROM payouts WHERE id = ?', pid);
  });
}

/* ---------- Ciclo de vida de una liquidación ---------- */
export function markPayoutPaid(payoutId, providerRef = null) {
  return tx(() => {
    const r = run(`UPDATE payouts SET status = 'paid', paid_at = ?, provider_ref = ? WHERE id = ? AND status = 'processing'`, nowIso(), providerRef, payoutId);
    if (!r.changes) return false;
    const p = one('SELECT * FROM payouts WHERE id = ?', payoutId);
    const owner = one(`SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? AND m.role = 'owner'`, p.org_id);
    const bank = json(p.bank_snapshot, {});
    if (owner) queueEmail({ orgId: p.org_id, to: owner.email, template: 'payout_paid', data: { net: p.net, fee: p.fee, kind: p.kind, bank: `${bank.bank} terminada en ${bank.last4}` }, dedupeKey: `payout:${p.id}` });
    return true;
  });
}

/** El banco rechazó la transferencia: se reversa el movimiento y el dinero vuelve al saldo. */
export function markPayoutFailed(payoutId, reason) {
  return tx(() => {
    const r = run(`UPDATE payouts SET status = 'failed', failure_reason = ? WHERE id = ? AND status = 'processing'`, reason, payoutId);
    if (!r.changes) return false;
    const p = one('SELECT * FROM payouts WHERE id = ?', payoutId);
    if (p.kind === 'settlement') entry({ orgId: p.org_id, payoutId: p.id, bucket: 'organizer', type: 'payout_reversal', amount: p.amount, memo: `Transferencia rechazada: ${reason}` });
    else {
      // Anticipo fallido: se deshace todo, incluida la comisión.
      for (const e of all(`SELECT * FROM ledger_entries WHERE payout_id = ? AND type IN ('advance_release','payout','advance_recoup','advance_fee')`, p.id)) {
        entry({ orgId: e.org_id, eventId: e.event_id, payoutId: p.id, bucket: e.bucket, type: `${e.type}_reversal`, amount: -e.amount, availableAt: e.available_at, memo: `Anticipo rechazado: ${reason}` });
      }
    }
    return true;
  });
}

/** Simula al banco en sandbox: las transferencias en proceso quedan pagadas. */
export function processPendingPayouts() {
  let n = 0;
  for (const p of all(`SELECT id FROM payouts WHERE status = 'processing'`)) if (markPayoutPaid(p.id, `sbx_tr_${p.id.slice(-8)}`)) n++;
  return n;
}

export function serializePayout(p) {
  return { id: p.id, kind: p.kind, status: p.status, amount: p.amount, fee: p.fee, net: p.net, eventId: p.event_id, bank: json(p.bank_snapshot), failureReason: p.failure_reason, createdAt: p.created_at, paidAt: p.paid_at };
}
export const listPayouts = orgId => all('SELECT * FROM payouts WHERE org_id = ? ORDER BY created_at DESC', orgId).map(serializePayout);

/** Resumen de impuestos por evento: parafiscal a declarar e IVA del cargo por servicio. */
export function taxSummary(orgId, eventId) {
  const rows = all(`SELECT type, SUM(amount) AS s FROM ledger_entries WHERE org_id = ? AND event_id = ? AND bucket = 'tax' GROUP BY type`, orgId, eventId);
  const g = t => rows.filter(r => r.type.startsWith(t)).reduce((a, r) => a + r.s, 0);
  return { parafiscal: g('parafiscal'), feeIva: g('fee_iva') };
}
