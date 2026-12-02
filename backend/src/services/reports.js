import { one, all } from '../db.js';
import { nowIso, json } from '../lib/util.js';
import { toCsv } from '../lib/csv.js';
import { DOC_TYPES } from '../lib/validate.js';
import { parafiscalInfo } from '../lib/pricing.js';
import { can } from './rbac.js';
import { checkinStats } from './checkin.js';
import { taxSummary } from './finance.js';

const PAID = `('paid','partially_refunded','refunded')`;

/**
 * Estadísticas de un evento en tiempo real. Staff ve conteos pero no dinero
 * (los campos de dinero se omiten, no se ponen en cero, para que el frontend no los muestre).
 */
export function eventStats(event, role) {
  const money = can(role, 'finance.read');
  const at = nowIso();
  const types = all('SELECT * FROM ticket_types WHERE event_id = ? ORDER BY sort', event.id);
  const sold = types.reduce((a, t) => a + t.sold, 0), capacity = types.reduce((a, t) => a + t.capacity, 0), held = types.reduce((a, t) => a + t.held, 0);
  const agg = one(`SELECT COUNT(*) AS orders, COALESCE(SUM(face_net),0) AS face, COALESCE(SUM(fee_total),0) AS fee, COALESCE(SUM(total),0) AS total
                   FROM orders WHERE event_id = ? AND status IN ${PAID}`, event.id);
  const refunded = one(`SELECT COALESCE(SUM(total),0) AS s, COALESCE(SUM(amount_face),0) AS f FROM refunds WHERE event_id = ? AND status != 'failed'`, event.id);
  const valueByType = Object.fromEntries(all(`SELECT ticket_type_id AS id, COALESCE(SUM(face_net),0) AS face FROM tickets WHERE event_id = ? AND status = 'valid' GROUP BY ticket_type_id`, event.id).map(r => [r.id, r.face]));
  // Boletas vendidas por hora (Bogotá) en las últimas 24 horas.
  const since = new Date(Date.parse(at) - 24 * 3600e3).toISOString();
  const hourly = all(`SELECT strftime('%Y-%m-%dT%H', datetime(o.paid_at, '-5 hours')) AS h, COUNT(t.id) AS tickets, COALESCE(SUM(t.face_net),0) AS face
                      FROM orders o JOIN tickets t ON t.order_id = o.id WHERE o.event_id = ? AND o.paid_at >= ? GROUP BY h ORDER BY h`, event.id, since);
  const lastHour = one(`SELECT COUNT(t.id) AS n FROM orders o JOIN tickets t ON t.order_id = o.id WHERE o.event_id = ? AND o.paid_at >= ?`, event.id, new Date(Date.parse(at) - 3600e3).toISOString()).n;
  const feed = all(`SELECT o.number, o.buyer_name, o.paid_at, o.total, o.promoter_id, (SELECT COUNT(*) FROM tickets t WHERE t.order_id = o.id) AS tickets,
                      (SELECT GROUP_CONCAT(DISTINCT name) FROM order_items oi WHERE oi.order_id = o.id) AS types, p.ref
                    FROM orders o LEFT JOIN promoters p ON p.id = o.promoter_id WHERE o.event_id = ? AND o.status IN ${PAID} ORDER BY o.paid_at DESC LIMIT 12`, event.id)
    .map(f => ({ number: f.number, buyer: f.buyer_name.split(' ')[0] + ' ' + (f.buyer_name.split(' ')[1]?.[0] ?? '') + '.', at: f.paid_at, tickets: f.tickets, types: f.types, ref: f.ref, ...(money ? { total: f.total } : {}) }));

  const out = {
    eventId: event.id, status: event.status, generatedAt: at,
    tickets: { sold, capacity, held, available: capacity - sold - held, soldPct: capacity ? Math.round(sold / capacity * 1000) / 10 : 0, lastHour },
    orders: agg.orders,
    byTicketType: types.map(t => ({ id: t.id, name: t.name, sold: t.sold, held: t.held, capacity: t.capacity, price: t.price, ...(money ? { faceValue: valueByType[t.id] || 0 } : {}) })),
    hourly: hourly.map(h => ({ hour: h.h + ':00', tickets: h.tickets, ...(money ? { faceValue: h.face } : {}) })),
    checkin: checkinStats(event.id),
    feed,
  };
  if (money) {
    out.money = {
      faceValue: agg.face, serviceFee: agg.fee, collected: agg.total, refunded: refunded.s, net: agg.total - refunded.s,
      ...taxSummary(event.org_id, event.id),
    };
  }
  return out;
}

export function orgSummary(orgId, role) {
  const money = can(role, 'finance.read');
  const events = all('SELECT * FROM events WHERE org_id = ? ORDER BY starts_at', orgId);
  const at = nowIso();
  const rows = events.map(e => {
    const t = one('SELECT COALESCE(SUM(sold),0) AS sold, COALESCE(SUM(capacity),0) AS cap FROM ticket_types WHERE event_id = ?', e.id);
    const m = one(`SELECT COALESCE(SUM(face_net),0) AS face FROM tickets WHERE event_id = ? AND status = 'valid'`, e.id);
    const onSale = e.status === 'published' && (!e.sales_start || e.sales_start <= at) && at <= (e.sales_end || e.starts_at);
    return { id: e.id, name: e.name, code: e.code, slug: e.slug, status: e.status, startsAt: e.starts_at, city: e.city, venue: e.venue, phase: e.status !== 'published' ? e.status : (onSale ? 'on_sale' : (e.sales_start > at ? 'upcoming' : 'closed')), sold: t.sold, capacity: t.cap, ...(money ? { faceValue: m.face } : {}) };
  });
  return {
    events: rows,
    totals: {
      onSale: rows.filter(r => r.phase === 'on_sale').length, upcoming: rows.filter(r => r.phase === 'upcoming').length,
      ticketsSold: rows.reduce((a, r) => a + r.sold, 0), ...(money ? { faceValue: rows.reduce((a, r) => a + r.faceValue, 0) } : {}),
    },
  };
}

/* ---------- Asistentes ---------- */
export function attendees(event, { q, ticketTypeId, checkedIn, status = 'valid' } = {}) {
  const where = ['t.event_id = ?'], p = [event.id];
  if (status !== 'all') { where.push('t.status = ?'); p.push(status); }
  if (ticketTypeId) { where.push('t.ticket_type_id = ?'); p.push(ticketTypeId); }
  if (checkedIn === 'true') where.push('t.checked_in_at IS NOT NULL');
  if (checkedIn === 'false') where.push('t.checked_in_at IS NULL');
  if (q) { where.push('(t.holder_name LIKE ? OR t.holder_email LIKE ? OR t.code LIKE ? OR t.holder_doc_number LIKE ? OR o.number LIKE ?)'); p.push(...Array(5).fill(`%${q}%`)); }
  return all(`SELECT t.*, tt.name AS type_name, o.number AS order_number, o.buyer_name, o.buyer_email, o.buyer_phone, o.paid_at, o.marketing_consent, pr.ref AS promoter_ref
              FROM tickets t JOIN ticket_types tt ON tt.id = t.ticket_type_id JOIN orders o ON o.id = t.order_id LEFT JOIN promoters pr ON pr.id = o.promoter_id
              WHERE ${where.join(' AND ')} ORDER BY o.paid_at, t.code`, ...p);
}

export function serializeAttendee(a, role) {
  return {
    ticketId: a.id, code: a.code, status: a.status, typeName: a.type_name, holder: { name: a.holder_name, email: a.holder_email, docType: a.holder_doc_type, docNumber: a.holder_doc_number, age: a.holder_age },
    answers: json(a.answers, {}), order: a.order_number, buyer: { name: a.buyer_name, email: a.buyer_email }, paidAt: a.paid_at,
    checkedInAt: a.checked_in_at, gate: a.checked_in_gate, promoter: a.promoter_ref,
    ...(can(role, 'finance.read') ? { faceValue: a.face_net, serviceFee: a.fee_total } : {}),
  };
}

const fmt = iso => iso ? new Date(Date.parse(iso) - 5 * 3600e3).toISOString().replace('T', ' ').slice(0, 16) : '';

/** CSV de asistentes. Incluye las preguntas extra del formulario como columnas; dinero solo para Owner/Admin. */
export function attendeesCsv(event, role, filters) {
  const rows = attendees(event, filters);
  const extra = event.form_mode === 'custom' ? (json(event.form_config, {}).extraFields || []) : [];
  const money = can(role, 'finance.read');
  const head = ['Código', 'Estado', 'Tipo de entrada', 'Nombre del asistente', 'Correo del asistente', 'Tipo de documento', 'Documento', 'Edad',
    ...extra.map(f => f.label), 'Orden', 'Comprador', 'Correo del comprador', 'Teléfono', 'Fecha de compra', 'Promotor', 'Acepta publicidad', 'Check-in', 'Puerta',
    ...(money ? ['Valor boleta', 'Cargo por servicio'] : [])];
  const body = rows.map(a => {
    const ans = json(a.answers, {});
    return [a.code, { valid: 'Vigente', refunded: 'Reembolsada', cancelled: 'Anulada' }[a.status], a.type_name, a.holder_name, a.holder_email, a.holder_doc_type ? DOC_TYPES[a.holder_doc_type] : '', a.holder_doc_number, a.holder_age,
      ...extra.map(f => typeof ans[f.key] === 'boolean' ? (ans[f.key] ? 'Sí' : 'No') : ans[f.key]),
      a.order_number, a.buyer_name, a.buyer_email, a.buyer_phone, fmt(a.paid_at), a.promoter_ref, a.marketing_consent ? 'Sí' : 'No', fmt(a.checked_in_at), a.checked_in_gate,
      ...(money ? [a.face_net, a.fee_total] : [])];
  });
  return toCsv([head, ...body]);
}

/** Reporte de contribución parafiscal (Ley 1493 de 2011) por evento. */
export function parafiscalReport(event) {
  const info = parafiscalInfo(event);
  const rows = all(`SELECT tt.name, tt.price, COUNT(t.id) AS tickets, COALESCE(SUM(t.face_net),0) AS base, COALESCE(SUM(t.parafiscal),0) AS contribution
                    FROM ticket_types tt LEFT JOIN tickets t ON t.ticket_type_id = tt.id AND t.status = 'valid' WHERE tt.event_id = ? GROUP BY tt.id ORDER BY tt.sort`, event.id);
  return {
    eventId: event.id, pulepCode: event.pulep_code, showType: event.show_type, performingArts: info.applies,
    uvt: info.uvt, threshold: info.threshold, rate: info.rate,
    byTicketType: rows.map(r => ({ name: r.name, price: r.price, applies: info.applies && r.price >= info.threshold, tickets: r.tickets, taxableBase: r.price >= info.threshold && info.applies ? r.base : 0, contribution: r.contribution })),
    totals: { contribution: rows.reduce((a, r) => a + r.contribution, 0), taxableTickets: rows.filter(r => info.applies && r.price >= info.threshold).reduce((a, r) => a + r.tickets, 0) },
  };
}

export function ledgerCsv(entries) {
  const L = { organizer: 'Organizador', platform: 'Plataforma', tax: 'Impuestos' };
  return toCsv([['Fecha', 'Cubeta', 'Tipo', 'Monto', 'Disponible desde', 'Evento', 'Orden', 'Detalle'],
    ...entries.map(e => [fmt(e.createdAt), L[e.bucket], e.type, e.amount, fmt(e.availableAt), e.eventId, e.orderId, e.memo])]);
}
