import { one, all, run } from '../db.js';
import { config } from '../config.js';
import { id, nowIso, now, token, sha256, slugify } from '../lib/util.js';
import { bogotaDate } from '../lib/dates.js';
import { fail, notFound } from '../lib/http.js';
import { V } from '../lib/validate.js';
import { audit } from './audit.js';

/**
 * Promotores con enlace `?ref=`. La atribución es "último clic dentro del apartado": el ref que
 * llega al crear el apartado queda en la orden. Cada promotor ve su propio tablero con un token
 * secreto, sin acceso a datos personales de los compradores.
 */
export function serializePromoter(p, event) {
  const slug = event?.slug;
  return {
    id: p.id, name: p.name, email: p.email, ref: p.ref, eventId: p.event_id, commissionPct: p.commission_pct, active: !!p.active, createdAt: p.created_at,
    link: slug ? `${config.publicBaseUrl}/e/${slug}?ref=${p.ref}` : null,
  };
}

export function createPromoter(ctx, body) {
  const v = new V(body);
  const name = v.str('name', { required: true, max: 120 });
  const email = v.email('email');
  const refRaw = v.str('ref', { max: 40 });
  const commissionPct = v.num('commissionPct', { min: 0, max: 50, def: 0 });
  const eventId = v.str('eventId', { max: 40 });
  v.done();
  if (eventId && !one('SELECT 1 FROM events WHERE id = ? AND org_id = ?', eventId, ctx.org.id)) fail(422, 'validation_failed', 'El evento no existe.', { eventId: 'No existe.' });
  const ref = slugify(refRaw || name);
  if (!ref) fail(422, 'validation_failed', 'El ref debe tener letras o números.', { ref: 'Inválido.' });
  if (one('SELECT 1 FROM promoters WHERE org_id = ? AND ref = ?', ctx.org.id, ref)) fail(409, 'ref_taken', `El ref "${ref}" ya está en uso.`);
  const accessToken = token();
  const pid = id('prm');
  run(`INSERT INTO promoters (id, org_id, event_id, name, email, ref, commission_pct, access_token_hash, created_at) VALUES (?,?,?,?,?,?,?,?,?)`,
    pid, ctx.org.id, eventId ?? null, name, email ?? null, ref, commissionPct, sha256(accessToken), nowIso());
  audit(ctx, 'promoter.created', 'promoter', pid, { ref });
  const p = one('SELECT * FROM promoters WHERE id = ?', pid);
  return { ...serializePromoter(p, eventId ? one('SELECT slug FROM events WHERE id = ?', eventId) : null), dashboardToken: accessToken, dashboardUrl: `${config.publicBaseUrl}/#promotor?token=${accessToken}` };
}

export function updatePromoter(ctx, promoterId, body) {
  const p = one('SELECT * FROM promoters WHERE id = ? AND org_id = ?', promoterId, ctx.org.id);
  if (!p) notFound('El promotor');
  const v = new V(body);
  const name = v.str('name', { max: 120 });
  const commissionPct = v.num('commissionPct', { min: 0, max: 50 });
  const active = v.bool('active');
  v.done();
  run('UPDATE promoters SET name = COALESCE(?, name), commission_pct = COALESCE(?, commission_pct), active = COALESCE(?, active) WHERE id = ?',
    name ?? null, commissionPct ?? null, active === undefined ? null : (active ? 1 : 0), p.id);
  audit(ctx, 'promoter.updated', 'promoter', p.id, body);
  return one('SELECT * FROM promoters WHERE id = ?', p.id);
}

export function rotatePromoterToken(ctx, promoterId) {
  const p = one('SELECT * FROM promoters WHERE id = ? AND org_id = ?', promoterId, ctx.org.id);
  if (!p) notFound('El promotor');
  const t = token();
  run('UPDATE promoters SET access_token_hash = ? WHERE id = ?', sha256(t), p.id);
  audit(ctx, 'promoter.token_rotated', 'promoter', p.id);
  return { dashboardToken: t, dashboardUrl: `${config.publicBaseUrl}/#promotor?token=${t}` };
}

export function listPromoters(orgId) { return all('SELECT * FROM promoters WHERE org_id = ? ORDER BY created_at', orgId); }

/** Visita al enlace del promotor (contador diario, sin guardar IP ni cookies). */
export function recordVisit(event, ref) {
  if (!ref) return false;
  const p = one(`SELECT id FROM promoters WHERE org_id = ? AND ref = ? AND active = 1 AND (event_id IS NULL OR event_id = ?)`, event.org_id, String(ref).toLowerCase(), event.id);
  if (!p) return false;
  run(`INSERT INTO promoter_visits (promoter_id, event_id, day, count) VALUES (?,?,?,1) ON CONFLICT(promoter_id, event_id, day) DO UPDATE SET count = count + 1`, p.id, event.id, bogotaDate(now()));
  return true;
}

/** Métricas de un promotor; `eventId` opcional. Las ventas cuentan solo órdenes pagadas, netas de reembolsos. */
export function promoterMetrics(promoterId, eventId = null) {
  const p = one('SELECT * FROM promoters WHERE id = ?', promoterId);
  const ev = eventId ? 'AND o.event_id = ?' : '';
  const args = eventId ? [promoterId, eventId] : [promoterId];
  const visits = one(`SELECT COALESCE(SUM(count),0) AS n FROM promoter_visits WHERE promoter_id = ? ${eventId ? 'AND event_id = ?' : ''}`, ...args).n;
  const sales = one(`SELECT COUNT(DISTINCT o.id) AS orders, COUNT(t.id) AS tickets, COALESCE(SUM(t.face_net),0) AS face
                     FROM orders o JOIN tickets t ON t.order_id = o.id AND t.status = 'valid'
                     WHERE o.promoter_id = ? ${ev}`, ...args);
  const byType = all(`SELECT tt.name, COUNT(t.id) AS tickets, SUM(t.face_net) AS face FROM orders o JOIN tickets t ON t.order_id = o.id AND t.status = 'valid'
                      JOIN ticket_types tt ON tt.id = t.ticket_type_id WHERE o.promoter_id = ? ${ev} GROUP BY tt.id ORDER BY tickets DESC`, ...args);
  const daily = all(`SELECT substr(datetime(o.paid_at, '-5 hours'), 1, 10) AS day, COUNT(DISTINCT o.id) AS orders, COUNT(t.id) AS tickets, SUM(t.face_net) AS face
                     FROM orders o JOIN tickets t ON t.order_id = o.id AND t.status = 'valid' WHERE o.promoter_id = ? ${ev} GROUP BY day ORDER BY day`, ...args);
  const visitsDaily = all(`SELECT day, SUM(count) AS visits FROM promoter_visits WHERE promoter_id = ? ${eventId ? 'AND event_id = ?' : ''} GROUP BY day ORDER BY day`, ...args);
  const recent = all(`SELECT o.number, o.paid_at, COUNT(t.id) AS tickets, SUM(t.face_net) AS face FROM orders o JOIN tickets t ON t.order_id = o.id AND t.status = 'valid'
                      WHERE o.promoter_id = ? ${ev} GROUP BY o.id ORDER BY o.paid_at DESC LIMIT 15`, ...args);
  return {
    promoter: { id: p.id, name: p.name, ref: p.ref, commissionPct: p.commission_pct },
    visits, orders: sales.orders, tickets: sales.tickets, faceValue: sales.face,
    commission: Math.round(sales.face * p.commission_pct / 100),
    conversionPct: visits ? Math.round(sales.orders / visits * 1000) / 10 : null,
    byTicketType: byType.map(b => ({ name: b.name, tickets: b.tickets, faceValue: b.face })),
    daily: daily.map(d => ({ day: d.day, orders: d.orders, tickets: d.tickets, faceValue: d.face })),
    visitsDaily,
    recentOrders: recent.map(r => ({ number: r.number.replace(/.{4}$/, '····'), paidAt: r.paid_at, tickets: r.tickets, faceValue: r.face })), // número parcial, sin datos personales
  };
}

/** Ranking de promotores de un evento (para el organizador). */
export function promoterLeaderboard(orgId, eventId) {
  return all(`SELECT * FROM promoters WHERE org_id = ? AND (event_id IS NULL OR event_id = ?) ORDER BY created_at`, orgId, eventId)
    .map(p => { const m = promoterMetrics(p.id, eventId); return { ...serializePromoter(p), visits: m.visits, orders: m.orders, tickets: m.tickets, faceValue: m.faceValue, commission: m.commission, conversionPct: m.conversionPct }; })
    .sort((a, b) => b.faceValue - a.faceValue);
}

export function promoterFromToken(t) {
  if (!t) return null;
  return one('SELECT * FROM promoters WHERE access_token_hash = ?', sha256(t));
}
