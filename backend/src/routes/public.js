import { one, all } from '../db.js';
import { config } from '../config.js';
import { fail, notFound, created, raw } from '../lib/http.js';
import { idempotent, rateLimit } from '../lib/guard.js';
import * as ev from '../services/events.js';
import * as inv from '../services/inventory.js';
import * as orders from '../services/orders.js';
import * as refunds from '../services/refunds.js';
import { recordVisit, promoterFromToken, promoterMetrics, serializePromoter } from '../services/promoters.js';
import { unsubscribe } from '../services/campaigns.js';
import { publicKeyPem } from '../services/tickets.js';
import { handlePaymentWebhook, sandboxEvent, paymentByRef } from '../services/webhooks.js';
import { nowIso } from '../lib/util.js';

const orgOf = e => one('SELECT * FROM organizations WHERE id = ?', e.org_id);
const orderToken = ctx => ctx.req.headers['x-order-token'] || ctx.query.token || ctx.body?.token;

export function publicRoutes(r) {
  r.get('/health', { auth: 'none' }, () => ({ ok: true, time: nowIso() }));

  /* ---------- Página pública del evento ---------- */
  r.get('/public/events', { auth: 'none' }, () =>
    all(`SELECT * FROM events WHERE status = 'published' AND starts_at > ? ORDER BY starts_at`, nowIso()).map(e => {
      const s = ev.serializeEvent(e);
      return { id: s.id, slug: s.slug, name: s.name, subtitle: s.subtitle, venue: s.venue, city: s.city, startsAt: s.startsAt, minAge: s.minAge, fromPrice: Math.min(...s.ticketTypes.map(t => t.price).filter(p => p >= 0)) || 0, soldOut: s.ticketTypes.every(t => t.status === 'sold_out') };
    }));
  r.get('/public/events/:slug', { auth: 'none' }, ctx => {
    const e = ev.getPublicEvent(ctx.params.slug);
    if (ctx.query.ref) recordVisit(e, ctx.query.ref);
    const org = orgOf(e);
    return { ...ev.serializeEvent(e), organizer: { name: org.name, nit: org.nit }, fee: { pct: org.fee_pct, fixedPerTicket: org.fee_fixed, ivaIncluded: true } };
  });
  r.post('/public/events/:slug/quote', { auth: 'none' }, ctx => {
    const e = ev.getPublicEvent(ctx.params.slug);
    return inv.quote({ event: e, org: orgOf(e), items: ctx.body.items, promoCode: ctx.body.promoCode });
  });

  /* ---------- Apartado → checkout → pago ---------- */
  r.post('/public/events/:slug/holds', { auth: 'none' }, ctx => {
    rateLimit(ctx, 'hold', { max: 30, windowMs: 60e3 });
    const e = ev.getPublicEvent(ctx.params.slug);
    return idempotent(ctx, `hold:${e.id}`, () => created(inv.createHold({ event: e, org: orgOf(e), items: ctx.body.items, promoCode: ctx.body.promoCode, ref: ctx.body.ref })));
  });
  r.delete('/public/holds/:holdId', { auth: 'none' }, ctx => {
    const h = one('SELECT * FROM holds WHERE id = ?', ctx.params.holdId);
    if (!h) notFound('El apartado');
    inv.releaseHold(h, 'released');
  });
  r.post('/public/holds/:holdId/checkout', { auth: 'none' }, ctx => {
    rateLimit(ctx, 'checkout', { max: 20, windowMs: 60e3 });
    const h = one('SELECT * FROM holds WHERE id = ?', ctx.params.holdId);
    if (!h) notFound('El apartado');
    const e = one('SELECT * FROM events WHERE id = ?', h.event_id);
    return idempotent(ctx, `checkout:${h.id}`, () => created(orders.checkout({ event: e, org: orgOf(e), holdId: h.id, body: ctx.body })));
  });

  /* ---------- Comprador: su orden, sus boletas ---------- */
  r.get('/public/orders/:orderId', { auth: 'none' }, ctx => {
    const o = orders.orderForBuyer(ctx.params.orderId, orderToken(ctx));
    const e = one('SELECT * FROM events WHERE id = ?', o.event_id);
    return { ...orders.serializeOrder(o, { withTickets: true, qr: true }), event: { name: e.name, slug: e.slug, startsAt: e.starts_at, venue: e.venue, city: e.city, status: e.status, pulepCode: e.pulep_code }, refund: refunds.evaluatePolicy(e) };
  });
  r.post('/public/orders/:orderId/refund', { auth: 'none' }, ctx => {
    const o = orders.orderForBuyer(ctx.params.orderId, orderToken(ctx));
    if (!['paid', 'partially_refunded'].includes(o.status)) fail(409, 'order_not_paid', 'La orden no tiene boletas por reembolsar.');
    const e = one('SELECT * FROM events WHERE id = ?', o.event_id);
    const pol = refunds.evaluatePolicy(e);
    if (!pol.allowed) fail(409, 'refund_not_allowed', pol.reason);
    const rf = refunds.createRefund({ order: o, kind: 'policy', ticketIds: Array.isArray(ctx.body.ticketIds) && ctx.body.ticketIds.length ? ctx.body.ticketIds : null,
      includeFee: pol.refundServiceFee, penaltyPct: pol.penaltyPct, reason: 'Solicitud del comprador' });
    return created(refunds.serializeRefund(rf));
  });
  r.get('/public/tickets/:ticketId', { auth: 'none' }, ctx => {
    const t = orders.ticketForHolder(ctx.params.ticketId, orderToken(ctx));
    const e = one('SELECT * FROM events WHERE id = ?', t.event_id);
    return { ...orders.serializeTicket(t, { qr: true }), event: { name: e.name, startsAt: e.starts_at, venue: e.venue, city: e.city, status: e.status, pulepCode: e.pulep_code } };
  });
  // El comprador (token de la orden) o el titular actual (token de la boleta) pueden transferirla.
  r.patch('/public/tickets/:ticketId/holder', { auth: 'none' }, ctx => {
    const t = one('SELECT * FROM tickets WHERE id = ?', ctx.params.ticketId);
    if (!t) notFound('La boleta');
    const tok = orderToken(ctx);
    try { orders.ticketForHolder(t.id, tok); } catch { orders.orderForBuyer(t.order_id, tok); }
    return orders.serializeTicket(orders.changeHolder({ ticket: t, body: ctx.body }));
  });

  /* ---------- Promotor: su tablero ---------- */
  r.get('/promoter/me', { auth: 'promoter' }, ctx => {
    const p = promoterFromToken(ctx.req.headers['x-promoter-token'] || ctx.query.token);
    if (!p) fail(401, 'unauthenticated', 'El enlace del tablero no es válido o fue renovado.');
    const events = all(`SELECT * FROM events WHERE org_id = ? AND (? IS NULL OR id = ?) AND status IN ('published','completed') ORDER BY starts_at`, p.org_id, p.event_id, p.event_id);
    return {
      ...promoterMetrics(p.id, ctx.query.eventId || null),
      links: events.map(e => ({ eventId: e.id, eventName: e.name, startsAt: e.starts_at, url: serializePromoter(p, e).link })),
    };
  });

  /* ---------- Varios ---------- */
  r.get('/public/unsubscribe', { auth: 'none' }, ctx => {
    unsubscribe(ctx.query);
    return raw('<!doctype html><meta charset="utf-8"><body style="font-family:Poppins,Arial;padding:48px;color:#191717"><h1 style="font-family:\'Bebas Neue\',Impact;font-weight:400">Listo</h1><p>No te enviaremos más correos promocionales de este organizador. Los correos de tus compras (boletas, cambios, reembolsos) siguen llegando.</p></body>', 'text/html; charset=utf-8');
  });
  r.get('/public/qr-key', { auth: 'none' }, () => raw(publicKeyPem(), 'text/plain; charset=utf-8'));

  /* ---------- Webhooks de pago ---------- */
  r.post('/webhooks/payments/:provider', { auth: 'webhook' }, ctx => handlePaymentWebhook(ctx.params.provider, ctx.rawBody, ctx.req.headers));

  /* ---------- Pasarela de prueba (solo fuera de producción) ---------- */
  if (config.env !== 'production' && config.payments.provider === 'sandbox') {
    r.get('/sandbox/checkout/:ref', { auth: 'none' }, ctx => {
      const p = paymentByRef(ctx.params.ref);
      if (!p) notFound('El pago');
      const amount = '$' + p.amount.toLocaleString('es-CO');
      return raw(`<!doctype html><meta charset="utf-8"><title>Pago de prueba</title>
<body style="font-family:Poppins,Arial;max-width:420px;margin:64px auto;color:#191717">
<h1 style="font-family:'Bebas Neue',Impact;font-weight:400;font-size:40px;margin:0">Pago de prueba</h1>
<p>Referencia ${p.provider_ref}. Total <b>${amount}</b>. Ningún dinero real se mueve.</p>
<form method="post" action="/api/sandbox/checkout/${p.provider_ref}/approve" style="display:inline"><button style="background:#db0d15;color:#fff;border:0;padding:12px 20px;border-radius:8px;font:inherit">Aprobar pago</button></form>
<form method="post" action="/api/sandbox/checkout/${p.provider_ref}/decline" style="display:inline;margin-left:8px"><button style="background:#fff;color:#191717;border:1px solid #191717;padding:12px 20px;border-radius:8px;font:inherit">Rechazar</button></form>
</body>`, 'text/html; charset=utf-8');
    });
    r.post('/sandbox/checkout/:ref/:action', { auth: 'none' }, ctx => {
      const p = paymentByRef(ctx.params.ref);
      if (!p) notFound('El pago');
      const type = { approve: 'payment.approved', decline: 'payment.declined' }[ctx.params.action];
      if (!type) fail(404, 'not_found', 'Acción desconocida.');
      const { body, headers } = sandboxEvent(type, { reference: p.provider_ref, amount: ctx.body.amount ?? p.amount, currency: 'COP', method: 'CARD' });
      return handlePaymentWebhook('sandbox', body, headers);
    });
  }
}
