import { one, all, run, tx } from '../db.js';
import { config } from '../config.js';
import { bus, json, nowIso } from '../lib/util.js';
import { fail, notFound, created, raw, KEEP_OPEN } from '../lib/http.js';
import { V, validateDocument } from '../lib/validate.js';
import { rateLimit } from '../lib/guard.js';
import { SHOW_TYPES } from '../lib/pricing.js';
import { DOC_TYPES } from '../lib/validate.js';
import * as auth from '../services/auth.js';
import { can, matrix, normalizeRole, permissionsFor, ROLE_LABELS } from '../services/rbac.js';
import * as ev from '../services/events.js';
import * as orders from '../services/orders.js';
import * as refunds from '../services/refunds.js';
import * as fin from '../services/finance.js';
import * as promoters from '../services/promoters.js';
import * as camp from '../services/campaigns.js';
import * as rep from '../services/reports.js';
import * as chk from '../services/checkin.js';
import { listAudit, audit } from '../services/audit.js';
import { jobStats } from '../services/jobs.js';

const O = '/orgs/:orgId';
const E = `${O}/events/:eventId`;
const event = ctx => ev.getEvent(ctx.org.id, ctx.params.eventId);
const admin = ctx => can(ctx.role, 'events.write');

export function adminRoutes(r) {
  /* ---------- Sesión ---------- */
  r.post('/auth/register', { auth: 'none' }, ctx => {
    rateLimit(ctx, 'register', { max: 10, windowMs: 3600e3 });
    const v = new V(ctx.body);
    const name = v.str('name', { required: true, min: 3, max: 120 });
    const email = v.email('email', { required: true });
    const password = v.str('password', { required: true, min: 8, max: 200, trim: false });
    const orgName = v.str('orgName', { required: true, min: 2, max: 140 });
    let nit = v.str('nit', { max: 20 });
    if (nit) { const d = validateDocument('NIT', nit); if (d.error) v.err('nit', d.error); else nit = d.number; }
    v.done();
    return created(auth.register({ name, email, password, orgName, nit }));
  });
  r.post('/auth/login', { auth: 'none' }, ctx => {
    rateLimit(ctx, 'login', { max: 20, windowMs: 15 * 60e3 });
    const v = new V(ctx.body);
    const email = v.email('email', { required: true });
    const password = v.str('password', { required: true, trim: false });
    v.done();
    return auth.login({ email, password });
  });
  r.post('/auth/logout', {}, ctx => { auth.logout(ctx.token); });
  r.get('/auth/me', {}, ctx => auth.me(ctx.user));
  r.post('/auth/invitations/accept', { auth: 'none' }, ctx => {
    const v = new V(ctx.body);
    const token = v.str('token', { required: true });
    const name = v.str('name', { max: 120 });
    const password = v.str('password', { min: 8, max: 200, trim: false });
    v.done();
    return auth.acceptInvitation({ token, name, password });
  });

  /* ---------- Organización y equipo ---------- */
  r.get(O, { perm: 'events.read' }, ctx => ({
    id: ctx.org.id, name: ctx.org.name, slug: ctx.org.slug, nit: ctx.org.nit, role: ctx.role, roleLabel: ROLE_LABELS[ctx.role], permissions: permissionsFor(ctx.role),
    ...(can(ctx.role, 'finance.read') ? { finance: fin.serializeFinanceSettings(ctx.org) } : {}),
  }));
  r.patch(O, { perm: 'org.write' }, ctx => {
    const v = new V(ctx.body);
    const name = v.str('name', { min: 2, max: 140 });
    let nit = v.str('nit', { max: 20 });
    if (nit) { const d = validateDocument('NIT', nit); if (d.error) v.err('nit', d.error); else nit = d.number; }
    v.done();
    run('UPDATE organizations SET name = COALESCE(?, name), nit = COALESCE(?, nit) WHERE id = ?', name ?? null, nit ?? null, ctx.org.id);
    audit(ctx, 'org.updated', 'organization', ctx.org.id, { name, nit });
    return one('SELECT id, name, slug, nit FROM organizations WHERE id = ?', ctx.org.id);
  });
  r.get(`${O}/permissions`, { perm: 'events.read' }, () => ({ roles: ROLE_LABELS, matrix: matrix() }));
  r.get(`${O}/team`, { perm: 'team.read' }, ctx => auth.listMembers(ctx.org.id));
  r.post(`${O}/team/invitations`, { perm: 'team.manage' }, ctx => {
    const v = new V(ctx.body);
    const email = v.email('email', { required: true });
    const role = normalizeRole(ctx.body.role);
    if (!role) v.err('role', 'Usa admin, staff o checkin.');
    v.done();
    return created(auth.invite(ctx, { email, role }));
  });
  r.delete(`${O}/team/invitations/:invId`, { perm: 'team.manage' }, ctx => {
    run('DELETE FROM invitations WHERE id = ? AND org_id = ? AND accepted_at IS NULL', ctx.params.invId, ctx.org.id);
    audit(ctx, 'team.invitation_revoked', 'invitation', ctx.params.invId);
  });
  r.patch(`${O}/team/:userId`, { perm: 'team.manage' }, ctx => {
    const role = normalizeRole(ctx.body.role);
    if (!role) fail(422, 'validation_failed', 'Rol inválido.', { role: 'Usa admin, staff o checkin.' });
    return auth.changeRole(ctx, ctx.params.userId, role);
  });
  r.delete(`${O}/team/:userId`, { perm: 'team.manage' }, ctx => { auth.removeMember(ctx, ctx.params.userId); });
  r.get(`${O}/audit`, { perm: 'audit.read' }, ctx => listAudit(ctx.org.id, Math.min(Number(ctx.query.limit) || 200, 1000)));

  /* ---------- Catálogos ---------- */
  r.get('/catalog', { auth: 'none' }, () => ({
    showTypes: Object.entries(SHOW_TYPES).map(([key, v]) => ({ key, ...v })), docTypes: DOC_TYPES, uvt: config.uvt,
    parafiscalRate: config.parafiscalRate, ivaRate: config.ivaRate, pulepPattern: config.pulepPattern.source,
  }));

  /* ---------- Eventos ---------- */
  r.get(`${O}/events`, { perm: 'events.read' }, ctx => ev.listEvents(ctx.org.id).map(e => ev.serializeEvent(e, { admin: admin(ctx) })));
  r.post(`${O}/events`, { perm: 'events.write' }, ctx => created(ev.serializeEvent(ev.createEvent(ctx, ctx.body), { admin: true })));
  r.get(E, { perm: 'events.read' }, ctx => {
    const e = event(ctx);
    const out = ev.serializeEvent(e, { admin: admin(ctx) });
    if (admin(ctx)) out.promoCodes = all('SELECT * FROM promo_codes WHERE event_id = ? ORDER BY created_at', e.id).map(ev.serializePromo);
    return out;
  });
  r.patch(E, { perm: 'events.write' }, ctx => ev.serializeEvent(ev.updateEvent(ctx, event(ctx), ctx.body), { admin: true }));
  r.delete(E, { perm: 'events.write' }, ctx => { ev.deleteEvent(ctx, event(ctx)); });
  r.post(`${E}/publish`, { perm: 'events.publish' }, ctx => ev.serializeEvent(ev.publishEvent(ctx, event(ctx)), { admin: true }));
  r.post(`${E}/cancel`, { perm: 'events.cancel' }, ctx => {
    const e = event(ctx);
    // Confirmación explícita: escribir el código del evento evita cancelaciones por error.
    if (String(ctx.body.confirm || '').toUpperCase() !== e.code) fail(422, 'confirmation_required', `Para cancelar escribe el código del evento (${e.code}) en "confirm". Se reembolsará a todos los compradores.`);
    const v = new V(ctx.body); const reason = v.str('reason', { required: true, max: 500 }); v.done();
    return refunds.cancelEvent(ctx, e, reason);
  });

  // Tipos de entrada
  r.post(`${E}/ticket-types`, { perm: 'events.write' }, ctx => { const e = event(ctx); return created(ev.serializeTicketType(ev.createTicketType(ctx, e, ctx.body), e, { admin: true })); });
  r.patch(`${E}/ticket-types/:ttId`, { perm: 'events.write' }, ctx => { const e = event(ctx); return ev.serializeTicketType(ev.updateTicketType(ctx, e, ctx.params.ttId, ctx.body), e, { admin: true }); });
  r.delete(`${E}/ticket-types/:ttId`, { perm: 'events.write' }, ctx => { ev.deleteTicketType(ctx, event(ctx), ctx.params.ttId); });

  // Códigos promocionales
  r.get(`${E}/promo-codes`, { perm: 'events.write' }, ctx => all('SELECT * FROM promo_codes WHERE event_id = ? ORDER BY created_at', event(ctx).id).map(ev.serializePromo));
  r.post(`${E}/promo-codes`, { perm: 'events.write' }, ctx => created(ev.serializePromo(ev.createPromo(ctx, event(ctx), ctx.body))));
  r.patch(`${E}/promo-codes/:promoId`, { perm: 'events.write' }, ctx => ev.serializePromo(ev.updatePromo(ctx, event(ctx), ctx.params.promoId, ctx.body)));
  r.delete(`${E}/promo-codes/:promoId`, { perm: 'events.write' }, ctx => { ev.deletePromo(ctx, event(ctx), ctx.params.promoId); });

  // Formulario y reembolsos
  r.put(`${E}/form`, { perm: 'events.write' }, ctx => ev.serializeEvent(ev.setForm(ctx, event(ctx), ctx.body), { admin: true }).form);
  r.put(`${E}/refund-policy`, { perm: 'events.write' }, ctx => ev.serializeEvent(ev.setRefundPolicy(ctx, event(ctx), ctx.body), { admin: true }).refundPolicy);

  /* ---------- Órdenes, boletas y reembolsos ---------- */
  r.get(`${E}/orders`, { perm: 'orders.read' }, ctx => orders.listOrders(event(ctx).id, { status: ctx.query.status, q: ctx.query.q, limit: Math.min(Number(ctx.query.limit) || 200, 1000), offset: Number(ctx.query.offset) || 0 }).map(o => orders.serializeOrder(o)));
  const orderOf = ctx => { const o = one('SELECT * FROM orders WHERE id = ? AND org_id = ?', ctx.params.orderId, ctx.org.id); if (!o) notFound('La orden'); return o; };
  r.get(`${O}/orders/:orderId`, { perm: 'orders.read' }, ctx => orders.serializeOrder(orderOf(ctx), { withTickets: true }));
  r.post(`${O}/orders/:orderId/refunds`, { perm: 'refunds.issue' }, ctx => {
    const o = orderOf(ctx);
    if (!['paid', 'partially_refunded'].includes(o.status)) fail(409, 'order_not_paid', 'Solo se reembolsan órdenes pagadas.');
    const v = new V(ctx.body);
    const includeFee = v.bool('includeServiceFee', { def: false });
    const reason = v.str('reason', { required: true, max: 500 });
    const ticketIds = ctx.body.ticketIds;
    if (ticketIds !== undefined && (!Array.isArray(ticketIds) || !ticketIds.length)) v.err('ticketIds', 'Debe ser una lista de boletas o no enviarse (toda la orden).');
    v.done();
    const rf = refunds.createRefund({ order: o, kind: 'manual', ticketIds: ticketIds ?? null, includeFee, reason, requestedBy: ctx.user.id });
    audit(ctx, 'refund.issued', 'refund', rf.id, { orderId: o.id, total: rf.total, includeFee });
    return created(refunds.serializeRefund(rf));
  });
  r.post(`${O}/orders/:orderId/resend`, { perm: 'tickets.resend' }, ctx => { orders.resendTickets(orderOf(ctx)); audit(ctx, 'tickets.resent', 'order', ctx.params.orderId); return { ok: true }; });
  r.patch(`${O}/tickets/:ticketId/holder`, { perm: 'tickets.manage' }, ctx => {
    const t = one('SELECT * FROM tickets WHERE id = ? AND org_id = ?', ctx.params.ticketId, ctx.org.id);
    if (!t) notFound('La boleta');
    const out = orders.changeHolder({ ticket: t, body: ctx.body, actor: 'admin' });
    audit(ctx, 'ticket.holder_changed', 'ticket', t.id, { from: t.holder_name, to: out.holder_name });
    return orders.serializeTicket(out);
  });
  r.get(`${O}/refunds`, { perm: 'finance.read' }, ctx => all('SELECT * FROM refunds WHERE org_id = ? ORDER BY created_at DESC LIMIT 500', ctx.org.id).map(refunds.serializeRefund));
  r.post(`${O}/refunds/:refundId/retry`, { perm: 'refunds.issue' }, ctx => { refunds.retryRefund(ctx, ctx.params.refundId); return { ok: true }; });

  /* ---------- Asistentes y reportes ---------- */
  r.get(`${E}/attendees`, { perm: 'attendees.read' }, ctx => rep.attendees(event(ctx), ctx.query).map(a => rep.serializeAttendee(a, ctx.role)));
  r.get(`${E}/attendees.csv`, { perm: 'attendees.read' }, ctx => {
    const e = event(ctx);
    audit(ctx, 'attendees.exported', 'event', e.id);
    return raw(rep.attendeesCsv(e, ctx.role, ctx.query), 'text/csv; charset=utf-8', `asistentes-${e.slug}.csv`);
  });
  r.get(`${O}/summary`, { perm: 'stats.read' }, ctx => rep.orgSummary(ctx.org.id, ctx.role));
  r.get(`${E}/stats`, { perm: 'stats.read' }, ctx => rep.eventStats(event(ctx), ctx.role));
  r.get(`${E}/stats/stream`, { perm: 'stats.read', sse: true }, ctx => {
    const e = event(ctx);
    const { res, req } = ctx;
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const push = () => res.write(`event: stats\ndata: ${JSON.stringify(rep.eventStats(e, ctx.role))}\n\n`);
    push();
    let timer = null;
    const onChange = () => { if (!timer) timer = setTimeout(() => { timer = null; push(); }, 500); }; // agrupa ráfagas de ventas
    bus.on(`event:${e.id}`, onChange);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => { bus.off(`event:${e.id}`, onChange); clearInterval(ping); clearTimeout(timer); });
    return KEEP_OPEN;
  });
  r.get(`${E}/parafiscal`, { perm: 'finance.read' }, ctx => rep.parafiscalReport(event(ctx)));

  /* ---------- Check-in ---------- */
  r.post(`${E}/checkin`, { perm: 'checkin' }, ctx => {
    const e = event(ctx);
    if (!ctx.body.qr && !ctx.body.code) fail(422, 'validation_failed', 'Envía el QR o el código de la boleta.');
    return chk.scan({ event: e, qr: ctx.body.qr, code: ctx.body.code, gate: ctx.body.gate ?? null, device: ctx.body.device ?? null, userId: ctx.user.id });
  });
  r.get(`${E}/checkin/manifest`, { perm: 'checkin' }, ctx => chk.manifest(event(ctx)));
  r.post(`${E}/checkin/sync`, { perm: 'checkin' }, ctx => {
    if (!Array.isArray(ctx.body.scans) || ctx.body.scans.length > 5000) fail(422, 'validation_failed', 'Envía "scans" como lista (máximo 5000).');
    return { results: chk.syncScans({ event: event(ctx), scans: ctx.body.scans, userId: ctx.user.id }) };
  });
  r.get(`${E}/checkin/stats`, { perm: 'checkin' }, ctx => chk.checkinStats(event(ctx).id));

  /* ---------- Promotores ---------- */
  r.get(`${O}/promoters`, { perm: 'promoters.manage' }, ctx => {
    const slugs = Object.fromEntries(ev.listEvents(ctx.org.id).map(e => [e.id, e]));
    return promoters.listPromoters(ctx.org.id).map(p => promoters.serializePromoter(p, slugs[p.event_id]));
  });
  r.post(`${O}/promoters`, { perm: 'promoters.manage' }, ctx => created(promoters.createPromoter(ctx, ctx.body)));
  r.patch(`${O}/promoters/:promoterId`, { perm: 'promoters.manage' }, ctx => promoters.serializePromoter(promoters.updatePromoter(ctx, ctx.params.promoterId, ctx.body)));
  r.post(`${O}/promoters/:promoterId/token`, { perm: 'promoters.manage' }, ctx => promoters.rotatePromoterToken(ctx, ctx.params.promoterId));
  r.get(`${O}/promoters/:promoterId/metrics`, { perm: 'promoters.manage' }, ctx => {
    if (!one('SELECT 1 FROM promoters WHERE id = ? AND org_id = ?', ctx.params.promoterId, ctx.org.id)) notFound('El promotor');
    return promoters.promoterMetrics(ctx.params.promoterId, ctx.query.eventId || null);
  });
  r.get(`${E}/promoters`, { perm: 'promoters.manage' }, ctx => promoters.promoterLeaderboard(ctx.org.id, event(ctx).id));

  /* ---------- Correos y campañas ---------- */
  r.get(`${O}/campaigns`, { perm: 'campaigns.manage' }, ctx => all('SELECT * FROM campaigns WHERE org_id = ? ORDER BY created_at DESC', ctx.org.id).map(camp.serializeCampaign));
  r.post(`${O}/campaigns`, { perm: 'campaigns.manage' }, ctx => created(camp.serializeCampaign(camp.createCampaign(ctx, ctx.body))));
  r.get(`${O}/campaigns/:campaignId`, { perm: 'campaigns.manage' }, ctx => {
    const c = camp.getCampaign(ctx.org.id, ctx.params.campaignId);
    return { ...camp.serializeCampaign(c), preview: camp.previewCampaign(c), delivery: camp.campaignStats(c) };
  });
  r.post(`${O}/campaigns/:campaignId/send`, { perm: 'campaigns.manage' }, ctx => {
    const v = new V(ctx.body); const scheduledAt = v.date('scheduledAt'); v.done();
    return camp.serializeCampaign(camp.sendCampaign(ctx, camp.getCampaign(ctx.org.id, ctx.params.campaignId), { scheduledAt }));
  });
  r.post(`${O}/campaigns/:campaignId/cancel`, { perm: 'campaigns.manage' }, ctx => { camp.cancelCampaign(ctx, camp.getCampaign(ctx.org.id, ctx.params.campaignId)); return { ok: true }; });
  r.get(`${O}/emails`, { perm: 'campaigns.manage' }, ctx => {
    const p = [ctx.org.id]; let where = 'org_id = ?';
    if (ctx.query.eventId) { where += ' AND event_id = ?'; p.push(ctx.query.eventId); }
    if (ctx.query.template) { where += ' AND template = ?'; p.push(ctx.query.template); }
    return all(`SELECT id, event_id, campaign_id, to_email, template, kind, subject, status, error, created_at, sent_at FROM emails WHERE ${where} ORDER BY created_at DESC LIMIT 300`, ...p)
      .map(e => ({ id: e.id, eventId: e.event_id, campaignId: e.campaign_id, to: e.to_email, template: e.template, kind: e.kind, subject: e.subject, status: e.status, error: e.error, createdAt: e.created_at, sentAt: e.sent_at }));
  });

  /* ---------- Finanzas ---------- */
  r.get(`${O}/finance/balance`, { perm: 'finance.read' }, ctx => fin.balances(ctx.org.id, ctx.query.eventId || null));
  r.get(`${O}/finance/ledger`, { perm: 'finance.read' }, ctx => fin.ledger(ctx.org.id, { eventId: ctx.query.eventId, limit: Math.min(Number(ctx.query.limit) || 500, 5000) }));
  r.get(`${O}/finance/ledger.csv`, { perm: 'finance.read' }, ctx => raw(rep.ledgerCsv(fin.ledger(ctx.org.id, { eventId: ctx.query.eventId, limit: 100000 })), 'text/csv; charset=utf-8', 'movimientos.csv'));
  r.get(`${O}/finance/payouts`, { perm: 'finance.read' }, ctx => fin.listPayouts(ctx.org.id));
  r.post(`${O}/finance/payouts`, { perm: 'finance.manage' }, ctx => {
    const p = fin.settle(ctx.org, { userId: ctx.user.id });
    audit(ctx, 'finance.settlement_requested', 'payout', p.id, { amount: p.amount });
    return created(fin.serializePayout(p));
  });
  r.get(`${O}/finance/settings`, { perm: 'finance.read' }, ctx => fin.serializeFinanceSettings(ctx.org));
  r.patch(`${O}/finance/settings`, { perm: 'finance.manage' }, ctx => fin.updateFinanceSettings(ctx, ctx.body));
  r.get(`${E}/advance`, { perm: 'finance.read' }, ctx => fin.advanceQuote(ctx.org, event(ctx)));
  r.post(`${E}/advance`, { perm: 'finance.manage' }, ctx => created(fin.serializePayout(fin.requestAdvance(ctx, event(ctx), Number(ctx.body.amount)))));

  /* ---------- Plataforma (equipo interno) ---------- */
  r.patch('/platform/orgs/:id', { auth: 'platform' }, ctx => {
    const o = one('SELECT * FROM organizations WHERE id = ?', ctx.params.id);
    if (!o) notFound('La organización');
    const v = new V(ctx.body);
    const f = {
      risk_tier: v.oneOf('riskTier', ['new', 'standard', 'trusted']), kyc_status: v.oneOf('kycStatus', ['pending', 'verified', 'rejected']),
      fee_pct: v.num('feePct', { min: 0, max: 0.3 }), fee_fixed: v.int('feeFixed', { min: 0, max: 50000 }), holdback_pct: v.num('holdbackPct', { min: 0, max: 1 }),
    };
    const paused = v.bool('payoutsPaused'); if (paused !== undefined) f.payouts_paused = paused ? 1 : 0;
    v.done();
    const keys = Object.keys(f).filter(k => f[k] !== undefined);
    if (keys.length) run(`UPDATE organizations SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map(k => f[k]), o.id);
    audit({ orgId: o.id, user: ctx.user, ip: ctx.ip }, 'platform.org_updated', 'organization', o.id, ctx.body);
    return fin.serializeFinanceSettings(one('SELECT * FROM organizations WHERE id = ?', o.id));
  });
  r.post('/platform/payouts/:id/fail', { auth: 'platform' }, ctx => ({ ok: fin.markPayoutFailed(ctx.params.id, String(ctx.body.reason || 'Rechazado por el banco').slice(0, 300)) }));
  r.post('/platform/payouts/:id/paid', { auth: 'platform' }, ctx => ({ ok: fin.markPayoutPaid(ctx.params.id, ctx.body.reference ?? null) }));
  r.get('/platform/jobs', { auth: 'platform' }, () => jobStats());
}

