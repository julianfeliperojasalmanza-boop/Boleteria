import { one, run, tx } from '../db.js';
import { nowIso, json } from '../lib/util.js';
import { provider } from './payments.js';
import { fulfill } from './orders.js';
import { createRefund, completeRefund, failRefund } from './refunds.js';

/**
 * Procesa un webhook de la pasarela. Garantías:
 *  - firma verificada antes de leer nada;
 *  - idempotente: (proveedor, id del evento) se guarda en la misma transacción que el efecto,
 *    así un reintento de la pasarela no duplica boletas ni movimientos;
 *  - el monto aprobado debe coincidir con el de la orden, si no queda en revisión.
 */
export function handlePaymentWebhook(providerName, rawBody, headers) {
  const prov = provider(providerName);
  const evt = prov.verifyWebhook(rawBody, headers);
  return tx(() => {
    const ins = run('INSERT OR IGNORE INTO webhook_events (provider, event_id, type, received_at) VALUES (?,?,?,?)', prov.name, evt.id, evt.type, nowIso());
    if (!ins.changes) return { received: true, duplicate: true };
    const d = evt.data;

    if (evt.type.startsWith('refund.')) {
      const r = one('SELECT * FROM refunds WHERE provider_ref = ? OR id = ?', d.reference, d.refundId ?? '');
      if (!r) return { received: true, ignored: 'refund_not_found' };
      if (evt.type === 'refund.succeeded') completeRefund(r.id, d.reference);
      else if (evt.type === 'refund.failed') failRefund(r.id, d.reason || 'Rechazado por la pasarela');
      return { received: true };
    }

    const p = one('SELECT * FROM payments WHERE provider = ? AND provider_ref = ?', prov.name, d.reference);
    if (!p) return { received: true, ignored: 'payment_not_found' };
    const order = one('SELECT * FROM orders WHERE id = ?', p.order_id);
    const ts = nowIso();

    switch (evt.type) {
      case 'payment.approved': {
        if (p.status === 'approved') return { received: true, duplicate: true };
        if (Number(d.amount) !== p.amount || (d.currency && d.currency !== 'COP')) {
          run(`UPDATE payments SET status = 'amount_mismatch', raw = ?, updated_at = ? WHERE id = ?`, JSON.stringify(d), ts, p.id);
          run(`UPDATE orders SET status = 'payment_review', updated_at = ? WHERE id = ?`, ts, order.id);
          return { received: true, review: 'amount_mismatch' };
        }
        run(`UPDATE payments SET status = 'approved', method = ?, raw = ?, updated_at = ? WHERE id = ?`, d.method ?? null, JSON.stringify(d), ts, p.id);
        // Si la orden había vencido, se reabre para cumplirla (o reembolsarla si ya no hay cupo).
        if (order.status === 'expired' || order.status === 'pending_payment') run(`UPDATE orders SET status = 'pending_payment' WHERE id = ?`, order.id);
        const r = fulfill(order);
        return { received: true, order: r.status };
      }
      case 'payment.declined':
        run(`UPDATE payments SET status = 'declined', raw = ?, updated_at = ? WHERE id = ? AND status = 'created'`, JSON.stringify(d), ts, p.id);
        return { received: true }; // el apartado sigue vigente: el comprador puede intentar otro medio
      case 'chargeback.created': {
        if (!['paid', 'partially_refunded'].includes(order.status)) return { received: true, ignored: 'order_not_paid' };
        createRefund({ order, kind: 'chargeback', reason: `Contracargo ${d.reason || ''}`.trim() });
        run('UPDATE organizations SET payouts_paused = CASE WHEN (SELECT COUNT(*) FROM refunds WHERE org_id = ? AND kind = \'chargeback\') >= 3 THEN 1 ELSE payouts_paused END WHERE id = ?', order.org_id, order.org_id);
        return { received: true };
      }
      default:
        return { received: true, ignored: evt.type };
    }
  });
}

/** Solo sandbox: firma un evento como lo haría la pasarela (para la página de pago de prueba y las pruebas). */
export function sandboxEvent(type, data) {
  const body = Buffer.from(JSON.stringify({ id: `evt_${data.reference}_${type}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, type, data }));
  return { body, headers: { 'x-signature': provider('sandbox').sign(body) } };
}

export const paymentByRef = ref => one('SELECT * FROM payments WHERE provider_ref = ?', ref);
