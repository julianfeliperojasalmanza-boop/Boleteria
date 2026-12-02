import { one, all, run, tx } from '../db.js';
import { config } from '../config.js';
import { id, nowIso, token, hmac, safeEqual, json, randomCode, emitEventChange } from '../lib/util.js';
import { addMinutes } from '../lib/dates.js';
import { fail, notFound } from '../lib/http.js';
import { V, validateDocument, DOC_TYPES } from '../lib/validate.js';
import { priceCart } from '../lib/pricing.js';
import { getActiveHold, releaseHold } from './inventory.js';
import { provider } from './payments.js';
import { newTicketCode, signTicket } from './tickets.js';
import { postSale } from './finance.js';
import { queueEmail } from './email.js';
import { createRefund } from './refunds.js';

/**
 * Enlaces de acceso sin contraseña. El token se deriva con HMAC del id y de un valor aleatorio
 * guardado en la orden (`access_token_hash`), así se puede regenerar para cada correo sin guardarlo
 * y se revoca cambiando ese valor. Las boletas tienen su propio enlace, atado a su versión: quien
 * recibe una boleta transferida no ve la orden del comprador, y al cambiar de titular el enlace viejo muere.
 */
export const orderAccessToken = o => hmac(`order:${o.id}:${o.access_token_hash}`).slice(0, 40);
export const ticketAccessToken = t => hmac(`ticket:${t.id}:${t.version}`).slice(0, 40);
export const orderLink = o => `${config.publicBaseUrl}/#boletas?orden=${o.id}&token=${orderAccessToken(o)}`;
export const ticketLink = t => `${config.publicBaseUrl}/#boleta?id=${t.id}&token=${ticketAccessToken(t)}`;

/* ---------- Formulario por asistente ---------- */
function validateAttendees(event, units, attendees, buyer) {
  const form = event.form_mode === 'custom' ? json(event.form_config, {}) : null;
  const errors = {};
  const list = Array.isArray(attendees) ? attendees : [];
  if (form && list.length !== units.length) fail(422, 'validation_failed', `Llena los datos de cada asistente (${units.length}).`, { attendees: `Se esperaban ${units.length} asistentes.` });

  // Si cada asistente indica su tipo de entrada, se emparejan por tipo; si no, por posición.
  let ordered = list;
  if (list.length === units.length && list.every(a => a?.ticketTypeId)) {
    const pool = new Map();
    for (const a of list) pool.set(a.ticketTypeId, [...(pool.get(a.ticketTypeId) || []), a]);
    ordered = units.map(u => pool.get(u.ticketTypeId)?.shift());
    if (ordered.some(a => !a)) fail(422, 'validation_failed', 'Los asistentes no coinciden con las boletas elegidas.', { attendees: 'Revisa el tipo de entrada de cada asistente.' });
  }

  const result = units.map((u, i) => {
    const a = ordered[i] || {};
    const v = new V(a, `attendees.${i}.`);
    const out = { ticketTypeId: u.ticketTypeId, answers: {} };
    if (!form) {
      out.holderName = v.str('fullName', { max: 140 }) || buyer.name;
      out.holderEmail = v.email('email') || buyer.email;
    } else {
      out.holderName = v.str('fullName', { required: true, min: 3, max: 140, msg: 'Escribe el nombre completo.' });
      out.holderEmail = v.email('email') || buyer.email;
      if (form.requireDocument) {
        const type = v.oneOf('docType', Object.keys(DOC_TYPES), { required: true });
        if (type) {
          const d = validateDocument(type, a.docNumber);
          if (d.error) v.err('docNumber', d.error); else { out.docType = type; out.docNumber = d.number; }
        }
      }
      if (form.requireAge) {
        out.age = v.int('age', { required: true, min: 0, max: 120 });
        if (event.min_age && out.age != null && out.age < event.min_age) v.err('age', `El evento es para mayores de ${event.min_age} años.`);
      }
      for (const f of form.extraFields || []) {
        const val = a.answers?.[f.key];
        const empty = val == null || val === '';
        if (empty) { if (f.required) v.err(`answers.${f.key}`, `${f.label}: es obligatorio.`); continue; }
        if (f.type === 'number' && !Number.isFinite(Number(val))) v.err(`answers.${f.key}`, `${f.label}: debe ser un número.`);
        else if (f.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(val))) v.err(`answers.${f.key}`, `${f.label}: correo inválido.`);
        else if (f.type === 'select' && !f.options.includes(String(val))) v.err(`answers.${f.key}`, `${f.label}: elige una de las opciones.`);
        else if (f.type === 'boolean' && typeof val !== 'boolean') v.err(`answers.${f.key}`, `${f.label}: debe ser sí o no.`);
        else if (f.type === 'date' && Number.isNaN(Date.parse(val))) v.err(`answers.${f.key}`, `${f.label}: fecha inválida.`);
        else out.answers[f.key] = f.type === 'number' ? Number(val) : (typeof val === 'string' ? val.trim().slice(0, 500) : val);
      }
    }
    Object.assign(errors, v.errors);
    return out;
  });
  if (Object.keys(errors).length) fail(422, 'validation_failed', 'Revisa los datos de los asistentes.', errors);
  return result;
}

/* ---------- Checkout ---------- */
export function checkout({ event, org, holdId, body }) {
  const hold = getActiveHold(holdId);
  if (hold.event_id !== event.id) fail(404, 'hold_not_found', 'El apartado no corresponde a este evento.');

  const v = new V(body.buyer || {}, 'buyer.');
  const buyer = {
    name: v.str('name', { required: true, min: 3, max: 140, msg: 'Escribe tu nombre completo.' }),
    email: v.email('email', { required: true }),
    phone: v.str('phone', { max: 20, pattern: /^\+?[\d\s-]{7,20}$/, msg: 'Teléfono inválido.' }),
  };
  if (body.buyer?.docType) {
    const type = v.oneOf('docType', Object.keys(DOC_TYPES));
    const d = type ? validateDocument(type, body.buyer.docNumber) : {};
    if (d.error) v.err('docNumber', d.error); else if (type) { buyer.docType = type; buyer.docNumber = d.number; }
  }
  // Ley 1581 de 2012: autorización expresa para tratar datos personales.
  if (body.dataConsent !== true) v.errors.dataConsent = 'Debes autorizar el tratamiento de tus datos personales para comprar.';
  v.done();

  return tx(() => {
    const existing = one(`SELECT * FROM orders WHERE hold_id = ? AND status = 'pending_payment'`, hold.id);
    if (existing) run(`UPDATE orders SET status = 'expired', updated_at = ? WHERE id = ?`, nowIso(), existing.id); // nuevo intento reemplaza al anterior

    const items = all('SELECT hi.qty, tt.* FROM hold_items hi JOIN ticket_types tt ON tt.id = hi.ticket_type_id WHERE hi.hold_id = ? ORDER BY tt.sort', hold.id);
    const promo = hold.promo_code_id ? one('SELECT * FROM promo_codes WHERE id = ?', hold.promo_code_id) : null;
    const pricing = priceCart({ event, org, items: items.map(({ qty, ...tt }) => ({ ticketType: tt, qty })), promo });
    const units = pricing.lines.flatMap(l => l.units.map(u => ({ ...u, ticketTypeId: l.ticketTypeId })));
    const attendees = validateAttendees(event, units, body.attendees, buyer);

    const oid = id('ord');
    const nonce = token();
    const ts = nowIso();
    const t = pricing.totals;
    run(`INSERT INTO orders (id, number, org_id, event_id, hold_id, status, buyer_name, buyer_email, buyer_phone, buyer_doc_type, buyer_doc_number, marketing_consent,
           promoter_id, promo_code_id, subtotal_face, discount, face_net, fee_net, fee_iva, fee_total, parafiscal, total, attendees_pending, access_token_hash, expires_at, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      oid, `${event.code}-${randomCode(6)}`, event.org_id, event.id, hold.id, 'pending_payment', buyer.name, buyer.email, buyer.phone ?? null, buyer.docType ?? null, buyer.docNumber ?? null,
      body.marketingConsent === true ? 1 : 0, hold.promoter_id, pricing.promo?.applied ? hold.promo_code_id : null,
      t.subtotalFace, t.discount, t.faceNet, t.feeNet, t.feeIva, t.feeTotal, t.parafiscal, t.total, JSON.stringify(attendees), nonce,
      addMinutes(ts, config.checkoutTtlMin), ts, ts);
    for (const l of pricing.lines) {
      run(`INSERT INTO order_items (id, order_id, ticket_type_id, name, unit_price, qty, discount, face_net, fee_net, fee_iva, fee_total, parafiscal, parafiscal_applies, units)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id('oi'), oid, l.ticketTypeId, l.name, l.unitPrice, l.qty, l.discount, l.faceNet, l.feeNet, l.feeIva, l.feeTotal, l.parafiscal, l.parafiscalApplies ? 1 : 0, JSON.stringify(l.units));
    }
    // Da tiempo extra para pagar: el apartado pasa de 10 a 15 minutos desde ahora.
    run('UPDATE holds SET expires_at = ? WHERE id = ?', addMinutes(ts, config.checkoutTtlMin), hold.id);

    const order = one('SELECT * FROM orders WHERE id = ?', oid);
    const accessToken = orderAccessToken(order);
    if (t.total === 0) {
      const p = provider('free').createPayment(order);
      run(`INSERT INTO payments (id, order_id, provider, provider_ref, amount, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)`, id('pmt'), oid, 'free', p.providerRef, 0, 'approved', ts, ts);
      fulfill(order);
      return { order: serializeOrder(one('SELECT * FROM orders WHERE id = ?', oid)), accessToken, payment: { required: false } };
    }
    const prov = provider();
    const p = prov.createPayment(order);
    run(`INSERT INTO payments (id, order_id, provider, provider_ref, amount, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)`, id('pmt'), oid, prov.name, p.providerRef, t.total, 'created', ts, ts);
    return { order: serializeOrder(order), accessToken, payment: { required: true, provider: prov.name, reference: p.providerRef, checkoutUrl: p.checkoutUrl, amount: t.total, expiresAt: order.expires_at } };
  });
}

/* ---------- Cumplimiento (pago aprobado) ---------- */

/**
 * Convierte el apartado en boletas vendidas. Idempotente: si la orden ya está pagada no hace nada.
 * Si el apartado venció antes de que llegara el pago, intenta tomar el cupo de nuevo; si ya no hay,
 * reembolsa el total automáticamente (orden "no cumplible").
 */
export function fulfill(order) {
  return tx(() => {
    const o = one('SELECT * FROM orders WHERE id = ?', order.id);
    if (o.status === 'paid' || o.status === 'refunded' || o.status === 'partially_refunded') return { status: o.status, duplicate: true };
    const event = one('SELECT * FROM events WHERE id = ?', o.event_id);
    const org = one('SELECT * FROM organizations WHERE id = ?', o.org_id);
    const items = all('SELECT * FROM order_items WHERE order_id = ?', o.id);
    const hold = o.hold_id ? one('SELECT * FROM holds WHERE id = ?', o.hold_id) : null;
    const ts = nowIso();

    let ok = true;
    if (event.status !== 'published') ok = false;
    else if (hold && hold.status === 'active') {
      run(`UPDATE holds SET status = 'converted' WHERE id = ?`, hold.id);
      for (const it of items) run('UPDATE ticket_types SET held = held - ?, sold = sold + ? WHERE id = ?', it.qty, it.qty, it.ticket_type_id);
      if (hold.promo_code_id) {
        if (o.promo_code_id) run('UPDATE promo_codes SET held_uses = held_uses - 1, uses = uses + 1 WHERE id = ?', hold.promo_code_id);
        else run('UPDATE promo_codes SET held_uses = held_uses - 1 WHERE id = ? AND held_uses > 0', hold.promo_code_id);
      }
    } else {
      // El apartado venció o se liberó: se intenta tomar el cupo otra vez, todo o nada.
      try {
        tx(() => {
          for (const it of items) {
            const r = run('UPDATE ticket_types SET sold = sold + ? WHERE id = ? AND sold + held + ? <= capacity', it.qty, it.ticket_type_id, it.qty);
            if (!r.changes) throw Object.assign(new Error('sin cupo'), { soldOut: true });
          }
        });
        if (o.promo_code_id) run('UPDATE promo_codes SET uses = uses + 1 WHERE id = ? AND (max_uses IS NULL OR uses + held_uses < max_uses)', o.promo_code_id);
      } catch (e) { if (!e.soldOut) throw e; ok = false; }
    }

    if (!ok) {
      run(`UPDATE orders SET status = 'paid', paid_at = ?, updated_at = ?, attendees_pending = NULL WHERE id = ?`, ts, ts, o.id);
      // Se registra la venta y de inmediato el reembolso total, para que el libro cuadre con la pasarela.
      const paid = one('SELECT * FROM orders WHERE id = ?', o.id);
      postSale(paid, event, org);
      createRefund({ order: paid, kind: 'unfulfillable', full: true, reason: event.status === 'cancelled' ? 'El evento fue cancelado antes de confirmar el pago.' : 'Sin cupo al confirmar el pago.', silentTickets: true });
      queueEmail({ orgId: o.org_id, eventId: o.event_id, to: o.buyer_email, template: 'order_unfulfillable', data: { buyerName: o.buyer_name, eventName: event.name, total: o.total }, dedupeKey: `unfulfillable:${o.id}` });
      emitEventChange(event.id, 'order');
      return { status: 'refunded', unfulfillable: true };
    }

    const attendees = json(o.attendees_pending, []);
    const created = [];
    let idx = 0;
    for (const it of items) {
      for (const u of json(it.units, [])) {
        const a = attendees[idx++] || {};
        const tid = id('tkt');
        const code = newTicketCode(event.code);
        run(`INSERT INTO tickets (id, code, order_id, order_item_id, event_id, org_id, ticket_type_id, version, status, holder_name, holder_email, holder_doc_type, holder_doc_number, holder_age, answers,
               face_net, fee_total, fee_net, fee_iva, parafiscal, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          tid, code, o.id, it.id, event.id, o.org_id, it.ticket_type_id, 1, 'valid', a.holderName || o.buyer_name, a.holderEmail || o.buyer_email,
          a.docType ?? null, a.docNumber ?? null, a.age ?? null, JSON.stringify(a.answers || {}), u.faceNet, u.feeTotal, u.feeNet, u.feeIva, u.parafiscal, ts);
        created.push({ id: tid, code, typeName: it.name, holderName: a.holderName || o.buyer_name, holderEmail: a.holderEmail || o.buyer_email });
      }
    }
    // Los datos de asistentes ya quedaron en cada boleta: se borran de la orden (minimización de datos).
    run(`UPDATE orders SET status = 'paid', paid_at = ?, updated_at = ?, attendees_pending = NULL, expires_at = NULL WHERE id = ?`, ts, ts, o.id);
    const paid = one('SELECT * FROM orders WHERE id = ?', o.id);
    postSale(paid, event, org);

    const link = orderLink(o);

    queueEmail({ orgId: o.org_id, eventId: event.id, to: o.buyer_email, template: 'order_confirmation', dedupeKey: `confirm:${o.id}`,
      data: { buyerName: o.buyer_name, orderNumber: o.number, eventName: event.name, startsAt: event.starts_at, venue: [event.venue, event.city].filter(Boolean).join(', '),
        items: items.map(i => ({ qty: i.qty, name: i.name, faceNet: i.face_net })), faceNet: o.face_net, discount: o.discount, feeTotal: o.fee_total, total: o.total, orderLink: link, pulep: event.pulep_code } });
    queueEmail({ orgId: o.org_id, eventId: event.id, to: o.buyer_email, template: 'ticket_delivery', dedupeKey: `tickets:${o.id}`,
      data: { name: o.buyer_name, eventName: event.name, startsAt: event.starts_at, venue: [event.venue, event.city].filter(Boolean).join(', '), tickets: created, orderLink: link } });
    // Asistentes con otro correo reciben solo su propia boleta (sin montos de la compra).
    const others = new Map();
    for (const c of created) if (c.holderEmail && c.holderEmail !== o.buyer_email) others.set(c.holderEmail, [...(others.get(c.holderEmail) || []), c]);
    for (const [email, tks] of others) {
      queueEmail({ orgId: o.org_id, eventId: event.id, to: email, template: 'ticket_delivery', dedupeKey: `tickets:${o.id}:${email}`,
        data: { name: tks[0].holderName, eventName: event.name, startsAt: event.starts_at, venue: [event.venue, event.city].filter(Boolean).join(', '), tickets: tks, orderLink: ticketLink({ id: tks[0].id, version: 1 }) } });
    }
    emitEventChange(event.id, 'order');
    return { status: 'paid', tickets: created.length };
  });
}

/* ---------- Lectura ---------- */
export function serializeOrder(o, { money = true, withTickets = false, qr = false } = {}) {
  const out = {
    id: o.id, number: o.number, eventId: o.event_id, status: o.status,
    buyer: { name: o.buyer_name, email: o.buyer_email, phone: o.buyer_phone, docType: o.buyer_doc_type, docNumber: o.buyer_doc_number },
    marketingConsent: !!o.marketing_consent, promoterId: o.promoter_id, expiresAt: o.expires_at, paidAt: o.paid_at, createdAt: o.created_at,
  };
  if (money) out.breakdown = { subtotalFace: o.subtotal_face, discount: o.discount, faceNet: o.face_net, feeNet: o.fee_net, feeIva: o.fee_iva, feeTotal: o.fee_total, parafiscalIncluded: o.parafiscal, total: o.total };
  if (withTickets) {
    out.tickets = all(`SELECT t.*, tt.name AS type_name FROM tickets t JOIN ticket_types tt ON tt.id = t.ticket_type_id WHERE t.order_id = ? ORDER BY t.created_at, t.rowid`, o.id)
      .map(t => serializeTicket(t, { qr, money }));
    if (money) out.refunds = all('SELECT * FROM refunds WHERE order_id = ? ORDER BY created_at', o.id).map(r => ({ id: r.id, kind: r.kind, status: r.status, face: r.amount_face, fee: r.amount_fee, total: r.total, reason: r.reason, createdAt: r.created_at, completedAt: r.completed_at }));
  }
  return out;
}

export function serializeTicket(t, { qr = false, money = false } = {}) {
  const out = {
    id: t.id, code: t.code, status: t.status, ticketTypeId: t.ticket_type_id, typeName: t.type_name, version: t.version,
    holder: { name: t.holder_name, email: t.holder_email, docType: t.holder_doc_type, docNumber: t.holder_doc_number, age: t.holder_age },
    answers: json(t.answers, {}), checkedInAt: t.checked_in_at, checkedInGate: t.checked_in_gate,
  };
  if (money) out.money = { faceNet: t.face_net, feeTotal: t.fee_total, parafiscal: t.parafiscal };
  if (qr && t.status === 'valid') out.qr = signTicket(t);
  return out;
}

/** Acceso del comprador a su orden con el token del enlace del correo. */
export function orderForBuyer(orderId, accessToken) {
  const o = one('SELECT * FROM orders WHERE id = ?', orderId);
  if (!o || !accessToken || !safeEqual(orderAccessToken(o), accessToken)) notFound('La orden');
  return o;
}

export function listOrders(eventId, { status, q, limit = 200, offset = 0 } = {}) {
  const where = ['event_id = ?'], p = [eventId];
  if (status) { where.push('status = ?'); p.push(status); }
  if (q) { where.push('(buyer_name LIKE ? OR buyer_email LIKE ? OR number LIKE ?)'); p.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  return all(`SELECT * FROM orders WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ? OFFSET ?`, ...p, limit, offset);
}

/* ---------- Cambio de titular ---------- */
export function changeHolder({ ticket, body, actor = 'buyer' }) {
  if (ticket.status !== 'valid') fail(409, 'ticket_not_valid', 'La boleta no está vigente.');
  if (ticket.checked_in_at) fail(409, 'already_used', 'La boleta ya se usó en la entrada.');
  const event = one('SELECT * FROM events WHERE id = ?', ticket.event_id);
  if (event.starts_at <= nowIso()) fail(409, 'event_started', 'El evento ya empezó; no se puede cambiar el titular.');
  const v = new V(body);
  const name = v.str('fullName', { required: true, min: 3, max: 140 });
  const email = v.email('email', { required: true });
  let docType = null, docNumber = null;
  if (event.form_mode === 'custom' && json(event.form_config, {}).requireDocument) {
    docType = v.oneOf('docType', Object.keys(DOC_TYPES), { required: true });
    if (docType) { const d = validateDocument(docType, body.docNumber); if (d.error) v.err('docNumber', d.error); else docNumber = d.number; }
  }
  v.done();
  run(`UPDATE tickets SET holder_name = ?, holder_email = ?, holder_doc_type = COALESCE(?, holder_doc_type), holder_doc_number = COALESCE(?, holder_doc_number), version = version + 1 WHERE id = ? AND status = 'valid'`,
    name, email, docType, docNumber, ticket.id);
  const t = one('SELECT * FROM tickets WHERE id = ?', ticket.id);
  queueEmail({ orgId: t.org_id, eventId: t.event_id, to: email, template: 'ticket_reissued', dedupeKey: `reissue:${t.id}:${t.version}`,
    data: { name, code: t.code, eventName: event.name, holderName: name, orderLink: ticketLink(t) } });
  emitEventChange(event.id, 'ticket');
  return t;
}

export function resendTickets(order) {
  const event = one('SELECT * FROM events WHERE id = ?', order.event_id);
  const tickets = all(`SELECT t.*, tt.name AS type_name FROM tickets t JOIN ticket_types tt ON tt.id = t.ticket_type_id WHERE t.order_id = ? AND t.status = 'valid'`, order.id);
  if (!tickets.length) fail(409, 'no_tickets', 'La orden no tiene boletas vigentes.');
  queueEmail({ orgId: order.org_id, eventId: event.id, to: order.buyer_email, template: 'ticket_delivery', dedupeKey: `resend:${order.id}:${Date.now()}`,
    data: { name: order.buyer_name, eventName: event.name, startsAt: event.starts_at, venue: [event.venue, event.city].filter(Boolean).join(', '),
      tickets: tickets.map(t => ({ code: t.code, typeName: t.type_name, holderName: t.holder_name })), orderLink: orderLink(order) } });
}

export { releaseHold };

/** Acceso a una sola boleta con su enlace (titular que no es el comprador). */
export function ticketForHolder(ticketId, accessToken) {
  const t = one('SELECT t.*, tt.name AS type_name FROM tickets t JOIN ticket_types tt ON tt.id = t.ticket_type_id WHERE t.id = ?', ticketId);
  if (!t || !accessToken || !safeEqual(ticketAccessToken(t), accessToken)) notFound('La boleta');
  return t;
}
