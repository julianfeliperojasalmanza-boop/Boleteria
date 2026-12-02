import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, makeOrg, makeEvent, buy, addMember, drain, clock, db, sandboxEvent, getOps } from './helpers.js';

let s, api;
before(async () => { s = await startServer(); api = s.api; });
after(async () => { await s.close(); });

const sumLedger = (orgId, bucket, extra = '', ...p) => db.one(`SELECT COALESCE(SUM(amount),0) AS s FROM ledger_entries WHERE org_id = ? AND bucket = ? ${extra}`, orgId, bucket, ...p).s;

test('publicar exige PULEP, tipo de espectáculo y al menos un tipo de entrada', async () => {
  const org = await makeOrg(api);
  const e = await api('POST', `/orgs/${org.orgId}/events`, { name: 'Mapalé', startsAt: '2027-02-13T19:00', venue: 'Sala Candelaria 42', city: 'Bogotá' }, { token: org.owner });
  assert.equal(e.status, 201);
  const pub = await api('POST', `/orgs/${org.orgId}/events/${e.data.id}/publish`, {}, { token: org.owner });
  assert.equal(pub.status, 422);
  const fields = pub.data.error.details.map(d => d.field);
  assert.ok(fields.includes('pulepCode') && fields.includes('showType') && fields.includes('ticketTypes'));
  const bad = await api('PATCH', `/orgs/${org.orgId}/events/${e.data.id}`, { pulepCode: '12-ABC' }, { token: org.owner });
  assert.equal(bad.status, 422);
  await api('PATCH', `/orgs/${org.orgId}/events/${e.data.id}`, { pulepCode: 'ktr482', showType: 'danza' }, { token: org.owner });
  await api('POST', `/orgs/${org.orgId}/events/${e.data.id}/ticket-types`, { name: 'Platea', price: 160000, capacity: 50 }, { token: org.owner });
  const ok = await api('POST', `/orgs/${org.orgId}/events/${e.data.id}/publish`, {}, { token: org.owner });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.pulepCode, 'KTR482');
  assert.equal(ok.data.performingArts, true);
  assert.ok(ok.data.publishIssues.some(i => i.field === 'uvt' && i.severity === 'warning'), 'avisa que la UVT 2027 es provisional');
  // La imagen es opcional: sin imagen el campo viene null (el frontend no reserva espacio).
  assert.equal(ok.data.ticketTypes[0].imageUrl, null);
});

test('compra completa: desglose separado, boletas con QR, correos y libro contable', async () => {
  const org = await makeOrg(api);
  const ev = await makeEvent(api, org, { types: [{ name: 'VIP', price: 480000, capacity: 10 }, { name: 'General', price: 120000, capacity: 10 }] });
  const r = await buy(api, ev, { items: [{ ticketTypeId: ev.tts[0].id, qty: 1 }, { ticketTypeId: ev.tts[1].id, qty: 2 }] });
  assert.equal(r.checkout.status, 201);
  const b = r.checkout.data.order.breakdown;
  assert.equal(b.faceNet, 480000 + 240000);
  assert.equal(b.feeTotal, (Math.round(480000 * 0.08) + 1900) + 2 * (Math.round(120000 * 0.08) + 1900));
  assert.equal(b.total, b.faceNet + b.feeTotal);
  assert.equal(b.parafiscalIncluded, 48000, 'solo la VIP supera 3 UVT');
  assert.equal(r.order.data.status, 'paid');
  assert.equal(r.order.data.tickets.length, 3);
  assert.ok(r.order.data.tickets.every(t => t.qr && t.code.startsWith(ev.code)));
  const tt = db.all('SELECT sold, held FROM ticket_types WHERE event_id = ? ORDER BY sort', ev.id);
  assert.deepEqual(tt.map(t => [t.sold, t.held]), [[1, 0], [2, 0]]);
  const mails = db.all('SELECT template, status FROM emails WHERE event_id = ?', ev.id);
  assert.deepEqual(mails.map(m => m.template).sort(), ['order_confirmation', 'ticket_delivery']);
  assert.ok(mails.every(m => m.status === 'sent'));
  // Libro: organizador recibe valor de boletas menos parafiscal; plataforma la base del cargo; impuestos IVA + parafiscal.
  assert.equal(sumLedger(org.orgId, 'organizer'), b.faceNet - 48000);
  assert.equal(sumLedger(org.orgId, 'platform'), b.feeNet);
  assert.equal(sumLedger(org.orgId, 'tax'), b.feeIva + 48000);
  const hb = sumLedger(org.orgId, 'organizer', `AND type = 'sale_holdback'`);
  assert.equal(hb, Math.round((b.faceNet - 48000) * 0.15));
});

test('webhook: firma obligatoria, idempotente y con verificación de monto', async () => {
  const org = await makeOrg(api);
  const ev = await makeEvent(api, org);
  const hold = await api('POST', `/public/events/${ev.slug}/holds`, { items: [{ ticketTypeId: ev.tts[0].id, qty: 2 }] });
  const co = await api('POST', `/public/holds/${hold.data.id}/checkout`, { buyer: { name: 'Camilo Rentería', email: 'camilo@correo.example' }, dataConsent: true });
  const ref = co.data.payment.reference;

  const forged = await api('POST', '/webhooks/payments/sandbox', JSON.stringify({ id: 'x', type: 'payment.approved', data: { reference: ref, amount: co.data.payment.amount } }), { headers: { 'Content-Type': 'application/json', 'x-signature': 'nope' } });
  assert.equal(forged.status, 401);

  const { body, headers } = sandboxEvent('payment.approved', { reference: ref, amount: co.data.payment.amount, currency: 'COP' });
  const h = { ...headers, 'Content-Type': 'application/json' };
  const results = await Promise.all([1, 2, 3].map(() => api('POST', '/webhooks/payments/sandbox', body, { headers: h })));
  assert.ok(results.every(x => x.status === 200));
  assert.equal(results.filter(x => x.data.duplicate).length, 2);
  assert.equal(db.one('SELECT COUNT(*) AS n FROM tickets WHERE order_id = ?', co.data.order.id).n, 2);
  assert.equal(db.one(`SELECT COUNT(*) AS n FROM ledger_entries WHERE order_id = ? AND type = 'service_fee'`, co.data.order.id).n, 1);

  // Monto distinto: la orden queda en revisión y no se emiten boletas.
  const hold2 = await api('POST', `/public/events/${ev.slug}/holds`, { items: [{ ticketTypeId: ev.tts[0].id, qty: 1 }] });
  const co2 = await api('POST', `/public/holds/${hold2.data.id}/checkout`, { buyer: { name: 'Camilo Rentería', email: 'camilo@correo.example' }, dataConsent: true });
  const mm = await api('POST', `/sandbox/checkout/${co2.data.payment.reference}/approve`, { amount: 1000 });
  assert.equal(mm.data.review, 'amount_mismatch');
  assert.equal(db.one('SELECT status FROM orders WHERE id = ?', co2.data.order.id).status, 'payment_review');
  assert.equal(db.one('SELECT COUNT(*) AS n FROM tickets WHERE order_id = ?', co2.data.order.id).n, 0);
});

test('sin sobreventa: 40 compradores simultáneos por 5 cupos', async () => {
  const org = await makeOrg(api);
  const ev = await makeEvent(api, org, { types: [{ name: 'Preventa', price: 90000, capacity: 5 }] });
  const res = await Promise.all(Array.from({ length: 40 }, () => api('POST', `/public/events/${ev.slug}/holds`, { items: [{ ticketTypeId: ev.tts[0].id, qty: 1 }] })));
  assert.equal(res.filter(r => r.status === 201).length, 5);
  assert.ok(res.filter(r => r.status !== 201).every(r => r.status === 409 && r.data.error.code === 'sold_out'));
  const t = db.one('SELECT sold, held, capacity FROM ticket_types WHERE id = ?', ev.tts[0].id);
  assert.equal(t.held, 5);
  // No se puede bajar el cupo por debajo de lo vendido + apartado.
  const lower = await api('PATCH', `/orgs/${org.orgId}/events/${ev.id}/ticket-types/${ev.tts[0].id}`, { capacity: 3 }, { token: org.owner });
  assert.equal(lower.status, 422);
});

test('apartado vence a los 10 minutos y libera el cupo; pago tardío sin cupo se reembolsa solo', async () => {
  const org = await makeOrg(api);
  const ev = await makeEvent(api, org, { types: [{ name: 'Única', price: 100000, capacity: 1 }] });
  const hold = await api('POST', `/public/events/${ev.slug}/holds`, { items: [{ ticketTypeId: ev.tts[0].id, qty: 1 }] });
  const co = await api('POST', `/public/holds/${hold.data.id}/checkout`, { buyer: { name: 'Persona Lenta', email: 'lenta@correo.example' }, dataConsent: true });
  assert.equal(co.status, 201);
  clock.advance(16 * 60e3); // checkout extiende a 15 min
  try {
    const again = await api('POST', `/public/events/${ev.slug}/holds`, { items: [{ ticketTypeId: ev.tts[0].id, qty: 1 }] });
    assert.equal(again.status, 201, 'el cupo vencido se libera para el siguiente');
    assert.equal(db.one('SELECT status FROM orders WHERE id = ?', co.data.order.id).status, 'expired');
    const co2 = await api('POST', `/public/holds/${again.data.id}/checkout`, { buyer: { name: 'Persona Rápida', email: 'rapida@correo.example' }, dataConsent: true });
    await api('POST', `/sandbox/checkout/${co2.data.payment.reference}/approve`, {});
    // Ahora llega el pago del primero: ya no hay cupo → reembolso automático total.
    const late = await api('POST', `/sandbox/checkout/${co.data.payment.reference}/approve`, {});
    assert.equal(late.data.order, 'refunded');
    await drain();
    const rf = db.one('SELECT * FROM refunds WHERE order_id = ?', co.data.order.id);
    assert.equal(rf.kind, 'unfulfillable');
    assert.equal(rf.status, 'succeeded');
    assert.equal(rf.total, co.data.payment.amount);
    assert.equal(db.one('SELECT sold, held FROM ticket_types WHERE id = ?', ev.tts[0].id).sold, 1);
    assert.equal(sumLedger(org.orgId, 'organizer', 'AND order_id = ?', co.data.order.id), 0);
  } finally { clock.reset(); }
});

test('pago tardío con cupo disponible: se vuelve a tomar el cupo y se emiten las boletas', async () => {
  const org = await makeOrg(api);
  const ev = await makeEvent(api, org, { types: [{ name: 'General', price: 50000, capacity: 10 }] });
  const hold = await api('POST', `/public/events/${ev.slug}/holds`, { items: [{ ticketTypeId: ev.tts[0].id, qty: 2 }] });
  const co = await api('POST', `/public/holds/${hold.data.id}/checkout`, { buyer: { name: 'Persona Lenta', email: 'lenta2@correo.example' }, dataConsent: true });
  clock.advance(20 * 60e3);
  try {
    await drain(); // nada en cola, pero simula el paso del tiempo
    const late = await api('POST', `/sandbox/checkout/${co.data.payment.reference}/approve`, {});
    assert.equal(late.data.order, 'paid');
    assert.deepEqual({ ...db.one('SELECT sold, held FROM ticket_types WHERE id = ?', ev.tts[0].id) }, { sold: 2, held: 0 });
  } finally { clock.reset(); }
});

test('formulario personalizado: documento, edad mínima y preguntas extra por asistente', async () => {
  const org = await makeOrg(api);
  const ev = await makeEvent(api, org, { types: [{ name: 'General', price: 70000, capacity: 20 }], patch: { minAge: 18 } });
  const form = await api('PUT', `/orgs/${org.orgId}/events/${ev.id}/form`, { mode: 'custom', requireDocument: true, requireAge: true,
    extraFields: [{ label: 'Talla de camiseta', type: 'select', options: ['S', 'M', 'L'], required: true }, { label: 'Empresa', type: 'text' }] }, { token: org.owner });
  assert.equal(form.status, 200);
  assert.equal(form.data.extraFields[0].key, 'talla_de_camiseta');
  const items = [{ ticketTypeId: ev.tts[0].id, qty: 2 }];

  const missing = await buy(api, ev, { items, attendees: [{ fullName: 'Ana Gómez' }] });
  assert.equal(missing.checkout.status, 422);

  const bad = await buy(api, ev, { items, attendees: [
    { fullName: 'Ana Gómez', docType: 'CC', docNumber: '1020304050', age: 17, answers: { talla_de_camiseta: 'M' } },
    { fullName: 'Distribuidora SAS', docType: 'NIT', docNumber: '890903938-1', age: 30, answers: { talla_de_camiseta: 'XL' } },
  ] });
  assert.equal(bad.checkout.status, 422);
  const d = bad.checkout.data.error.details;
  assert.match(d['attendees.0.age'], /mayores de 18/);
  assert.match(d['attendees.1.docNumber'], /dígito de verificación/);
  assert.ok(d['attendees.1.answers.talla_de_camiseta']);

  const ok = await buy(api, ev, { items, attendees: [
    { fullName: 'Ana Gómez', docType: 'CC', docNumber: '1.020.304.050', age: 25, answers: { talla_de_camiseta: 'M', empresa: 'Ruido' } },
    { fullName: 'Luis Mena', email: 'luis@correo.example', docType: 'NIT', docNumber: '890903938', age: 30, answers: { talla_de_camiseta: 'L' } },
  ] });
  assert.equal(ok.checkout.status, 201);
  const t = ok.order.data.tickets;
  assert.equal(t[0].holder.docNumber, '1020304050');
  assert.equal(t[1].holder.docNumber, '890903938-8');
  assert.equal(t[0].answers.talla_de_camiseta, 'M');
  // Luis recibe su boleta en un correo aparte, con enlace solo a su boleta.
  const luis = db.one(`SELECT body_text FROM emails WHERE to_email = 'luis@correo.example'`);
  assert.match(luis.body_text, /#boleta\?id=/);
  // Sin autorización de datos (Ley 1581) no se puede comprar.
  const hold = await api('POST', `/public/events/${ev.slug}/holds`, { items: [{ ticketTypeId: ev.tts[0].id, qty: 1 }] });
  const nc = await api('POST', `/public/holds/${hold.data.id}/checkout`, { buyer: { name: 'Sin Consentimiento', email: 'x@correo.example' } });
  assert.equal(nc.status, 422);
  assert.ok(nc.data.error.details.dataConsent);
});

test('códigos promocionales: descuento, límite de usos sin sobrepasarse', async () => {
  const org = await makeOrg(api);
  const ev = await makeEvent(api, org, { types: [{ name: 'General', price: 100000, capacity: 50 }] });
  const pc = await api('POST', `/orgs/${org.orgId}/events/${ev.id}/promo-codes`, { code: 'metal20', kind: 'percent', value: 20, maxUses: 2 }, { token: org.owner });
  assert.equal(pc.status, 201);
  assert.equal(pc.data.code, 'METAL20');
  const q = await api('POST', `/public/events/${ev.slug}/quote`, { items: [{ ticketTypeId: ev.tts[0].id, qty: 1 }], promoCode: 'METAL20' });
  assert.equal(q.data.totals.discount, 20000);
  const holds = await Promise.all(Array.from({ length: 6 }, () => api('POST', `/public/events/${ev.slug}/holds`, { items: [{ ticketTypeId: ev.tts[0].id, qty: 1 }], promoCode: 'metal20' })));
  assert.equal(holds.filter(h => h.status === 201).length, 2);
  const nope = await api('POST', `/public/events/${ev.slug}/quote`, { items: [{ ticketTypeId: ev.tts[0].id, qty: 1 }], promoCode: 'NOEXISTE' });
  assert.equal(nope.data.promo.applied, false);
});

test('idempotencia: el mismo Idempotency-Key no crea dos apartados', async () => {
  const org = await makeOrg(api);
  const ev = await makeEvent(api, org, { types: [{ name: 'General', price: 100000, capacity: 50 }] });
  const h = { 'Idempotency-Key': 'doble-clic-123' };
  const a = await api('POST', `/public/events/${ev.slug}/holds`, { items: [{ ticketTypeId: ev.tts[0].id, qty: 2 }] }, { headers: h });
  const b = await api('POST', `/public/events/${ev.slug}/holds`, { items: [{ ticketTypeId: ev.tts[0].id, qty: 2 }] }, { headers: h });
  assert.equal(a.data.id, b.data.id);
  assert.equal(db.one('SELECT held FROM ticket_types WHERE id = ?', ev.tts[0].id).held, 2);
});

test('cancelar evento: solo Owner, reembolso total incluido el cargo por servicio', async () => {
  const org = await makeOrg(api);
  const ev = await makeEvent(api, org, { types: [{ name: 'VIP', price: 480000, capacity: 20 }, { name: 'General', price: 120000, capacity: 20 }] });
  await api('PUT', `/orgs/${org.orgId}/events/${ev.id}/refund-policy`, { type: 'before_event', hoursBefore: 48, penaltyPct: 10, refundServiceFee: false }, { token: org.owner });
  const b1 = await buy(api, ev, { items: [{ ticketTypeId: ev.tts[0].id, qty: 2 }] });
  const b2 = await buy(api, ev, { items: [{ ticketTypeId: ev.tts[1].id, qty: 3 }] });
  // El comprador 2 pide reembolso de 1 boleta por la regla (sin cargo, con 10 % de penalidad).
  const tk = b2.order.data.tickets[0];
  const pr = await api('POST', `/public/orders/${b2.checkout.data.order.id}/refund`, { token: b2.token, ticketIds: [tk.id] });
  assert.equal(pr.status, 201);
  assert.equal(pr.data.face, 108000);
  assert.equal(pr.data.fee, 0);
  await drain();

  const admin = await addMember(api, org, 'admin');
  const denied = await api('POST', `/orgs/${org.orgId}/events/${ev.id}/cancel`, { reason: 'Lluvia', confirm: ev.code }, { token: admin });
  assert.equal(denied.status, 403);
  const noConfirm = await api('POST', `/orgs/${org.orgId}/events/${ev.id}/cancel`, { reason: 'Lluvia' }, { token: org.owner });
  assert.equal(noConfirm.status, 422);
  const c = await api('POST', `/orgs/${org.orgId}/events/${ev.id}/cancel`, { reason: 'Problemas de producción', confirm: ev.code }, { token: org.owner });
  assert.equal(c.status, 200);
  await drain();

  for (const b of [b1, b2]) {
    const o = db.one('SELECT * FROM orders WHERE id = ?', b.checkout.data.order.id);
    const refunded = db.one(`SELECT COALESCE(SUM(amount_fee),0) AS fee, COALESCE(SUM(total),0) AS total FROM refunds WHERE order_id = ? AND status = 'succeeded'`, o.id);
    assert.equal(o.status, 'refunded');
    assert.equal(refunded.fee, o.fee_total, 'devuelve todo el cargo por servicio');
  }
  // b1 recibe exactamente lo que pagó.
  const r1 = db.one(`SELECT SUM(total) AS t FROM refunds WHERE order_id = ?`, b1.checkout.data.order.id).t;
  assert.equal(r1, b1.checkout.data.order.breakdown.total);
  assert.equal(db.one(`SELECT COUNT(*) AS n FROM tickets WHERE event_id = ? AND status = 'valid'`, ev.id).n, 0);
  assert.equal(db.one(`SELECT COUNT(*) AS n FROM emails WHERE event_id = ? AND template = 'event_cancelled'`, ev.id).n, 2);
  // Ventas ya no se aceptan.
  const h = await api('POST', `/public/events/${ev.slug}/holds`, { items: [{ ticketTypeId: ev.tts[0].id, qty: 1 }] });
  assert.equal(h.status, 409);
});

test('regla de reembolso: fuera de plazo se rechaza', async () => {
  const org = await makeOrg(api);
  const ev = await makeEvent(api, org, { types: [{ name: 'General', price: 100000, capacity: 20 }] });
  await api('PUT', `/orgs/${org.orgId}/events/${ev.id}/refund-policy`, { type: 'before_event', hoursBefore: 72, refundServiceFee: true }, { token: org.owner });
  const b = await buy(api, ev);
  assert.equal(b.order.data.refund.allowed, true);
  clock.advance(Date.parse('2027-03-11T00:00:00Z') - Date.now());
  try {
    const r = await api('POST', `/public/orders/${b.checkout.data.order.id}/refund`, { token: b.token });
    assert.equal(r.status, 409);
    assert.match(r.data.error.message, /plazo/);
  } finally { clock.reset(); }
  const none = await makeEvent(api, org);
  const b2 = await buy(api, none);
  const r2 = await api('POST', `/public/orders/${b2.checkout.data.order.id}/refund`, { token: b2.token });
  assert.equal(r2.status, 409);
});

test('roles: Staff sin dinero, Solo Check-in solo escanea, Admin sin configuración de pagos', async () => {
  const org = await makeOrg(api);
  const ev = await makeEvent(api, org);
  await buy(api, ev);
  const staff = await addMember(api, org, 'staff');
  const door = await addMember(api, org, 'checkin');
  const admin = await addMember(api, org, 'admin');
  const P = `/orgs/${org.orgId}`;

  assert.equal((await api('GET', `${P}/finance/balance`, undefined, { token: staff })).status, 403);
  assert.equal((await api('GET', `${P}/events/${ev.id}/orders`, undefined, { token: staff })).status, 403);
  const st = await api('GET', `${P}/events/${ev.id}/stats`, undefined, { token: staff });
  assert.equal(st.status, 200);
  assert.equal(st.data.money, undefined);
  assert.equal(st.data.byTicketType[0].faceValue, undefined);
  assert.equal(st.data.tickets.sold, 1);
  const att = await api('GET', `${P}/events/${ev.id}/attendees`, undefined, { token: staff });
  assert.equal(att.status, 200);
  assert.equal(att.data[0].faceValue, undefined);

  assert.equal((await api('GET', `${P}/events/${ev.id}/attendees`, undefined, { token: door })).status, 403);
  assert.equal((await api('GET', `${P}/events/${ev.id}/stats`, undefined, { token: door })).status, 403);
  assert.equal((await api('GET', `${P}/events/${ev.id}/checkin/manifest`, undefined, { token: door })).status, 200);
  assert.equal((await api('PATCH', `${P}/events/${ev.id}`, { name: 'Hack' }, { token: door })).status, 403);

  assert.equal((await api('GET', `${P}/finance/balance`, undefined, { token: admin })).status, 200);
  assert.equal((await api('PATCH', `${P}/finance/settings`, { payoutMode: 'manual' }, { token: admin })).status, 403);
  assert.equal((await api('POST', `${P}/finance/payouts`, {}, { token: admin })).status, 403);
  assert.equal((await api('POST', `${P}/team/invitations`, { email: 'x@y.example', role: 'admin' }, { token: admin })).status, 403);
  assert.equal((await api('GET', `${P}/audit`, undefined, { token: admin })).status, 403);

  const me = await api('GET', '/auth/me', undefined, { token: door });
  assert.deepEqual(me.data.organizations[0].permissions, ['events.read', 'checkin']);
  // Los intentos denegados quedan auditados.
  assert.ok(db.one(`SELECT COUNT(*) AS n FROM audit_log WHERE org_id = ? AND action = 'access.denied'`, org.orgId).n >= 5);
  // Otra organización no ve nada.
  const other = await makeOrg(api);
  assert.equal((await api('GET', `${P}/events`, undefined, { token: other.owner })).status, 404);
  assert.equal((await api('GET', `${P}/events/${ev.id}/stats`, undefined)).status, 401);
});

test('CSV de asistentes: columnas del formulario, sin dinero para Staff', async () => {
  const org = await makeOrg(api);
  const ev = await makeEvent(api, org, { types: [{ name: 'General', price: 80000, capacity: 20 }] });
  await api('PUT', `/orgs/${org.orgId}/events/${ev.id}/form`, { mode: 'custom', requireDocument: true, extraFields: [{ label: 'Restricción alimentaria', type: 'text' }] }, { token: org.owner });
  await buy(api, ev, { buyer: { name: 'Mariana; "La Mona" Ruiz' }, attendees: [{ fullName: 'Mariana Ruiz', docType: 'CC', docNumber: '52123456', answers: { restriccion_alimentaria: 'Vegetariana' } }] });
  const staff = await addMember(api, org, 'staff');
  const own = await fetch(`${s.base}/orgs/${org.orgId}/events/${ev.id}/attendees.csv`, { headers: { Authorization: `Bearer ${org.owner}` } });
  assert.equal(own.status, 200);
  assert.match(own.headers.get('content-type'), /text\/csv/);
  assert.match(own.headers.get('content-disposition'), /asistentes-.*\.csv/);
  const csv = await own.text();
  const lines = csv.replace(/^﻿/, '').trim().split('\r\n');
  assert.equal(lines.length, 2);
  assert.ok(lines[0].includes('Restricción alimentaria') && lines[0].includes('Valor boleta'));
  assert.ok(lines[1].includes('Vegetariana') && lines[1].includes('52123456'));
  assert.ok(lines[1].includes('"Mariana; ""La Mona"" Ruiz"'));
  const st = await (await fetch(`${s.base}/orgs/${org.orgId}/events/${ev.id}/attendees.csv`, { headers: { Authorization: `Bearer ${staff}` } })).text();
  assert.ok(!st.includes('Valor boleta') && !st.includes('Cargo por servicio'));
});

test('promotores: visitas, atribución por ?ref=, métricas y tablero propio sin datos personales', async () => {
  const org = await makeOrg(api);
  const ev = await makeEvent(api, org, { types: [{ name: 'General', price: 100000, capacity: 50 }] });
  const p = await api('POST', `/orgs/${org.orgId}/promoters`, { name: 'Caribe Sur', ref: 'caribesur', commissionPct: 5 }, { token: org.owner });
  assert.equal(p.status, 201);
  for (let i = 0; i < 4; i++) await api('GET', `/public/events/${ev.slug}?ref=caribesur`);
  await buy(api, ev, { ref: 'caribesur', items: [{ ticketTypeId: ev.tts[0].id, qty: 2 }] });
  await buy(api, ev, { ref: 'CARIBESUR' });
  await buy(api, ev); // sin promotor
  const m = await api('GET', `/orgs/${org.orgId}/promoters/${p.data.id}/metrics?eventId=${ev.id}`, undefined, { token: org.owner });
  assert.equal(m.data.visits, 4);
  assert.equal(m.data.orders, 2);
  assert.equal(m.data.tickets, 3);
  assert.equal(m.data.faceValue, 300000);
  assert.equal(m.data.commission, 15000);
  assert.equal(m.data.conversionPct, 50);
  const dash = await api('GET', '/promoter/me', undefined, { headers: { 'X-Promoter-Token': p.data.dashboardToken } });
  assert.equal(dash.status, 200);
  assert.equal(dash.data.tickets, 3);
  assert.ok(!JSON.stringify(dash.data).includes('@correo.example'), 'no expone correos de compradores');
  assert.ok(dash.data.links[0].url.includes('?ref=caribesur'));
  const board = await api('GET', `/orgs/${org.orgId}/events/${ev.id}/promoters`, undefined, { token: org.owner });
  assert.equal(board.data[0].ref, 'caribesur');
  assert.equal((await api('GET', '/promoter/me', undefined, { headers: { 'X-Promoter-Token': 'falso' } })).status, 401);
});

test('check-in: entra una vez; QR adulterado o de versión anterior no sirve', async () => {
  const org = await makeOrg(api);
  const ev = await makeEvent(api, org);
  const b = await buy(api, ev);
  const t = b.order.data.tickets[0];
  const door = await addMember(api, org, 'checkin');
  const url = `/orgs/${org.orgId}/events/${ev.id}/checkin`;
  const [a, c] = await Promise.all([api('POST', url, { qr: t.qr, gate: 'Puerta 1' }, { token: door }), api('POST', url, { qr: t.qr, gate: 'Puerta 2' }, { token: door })]);
  assert.deepEqual([a.data.result, c.data.result].sort(), ['duplicate', 'ok']);
  const tampered = t.qr.slice(0, -3) + (t.qr.endsWith('A') ? 'BBB' : 'AAA');
  assert.equal((await api('POST', url, { qr: tampered }, { token: door })).data.result, 'invalid');

  const b2 = await buy(api, ev);
  const t2 = b2.order.data.tickets[0];
  const ch = await api('PATCH', `/public/tickets/${t2.id}/holder`, { token: b2.token, fullName: 'Nuevo Titular', email: 'nuevo@correo.example' });
  assert.equal(ch.status, 200);
  assert.equal(ch.data.version, 2);
  assert.equal((await api('POST', url, { qr: t2.qr }, { token: door })).data.result, 'revoked');
  const fresh = await api('GET', `/public/orders/${b2.checkout.data.order.id}?token=${b2.token}`);
  assert.equal((await api('POST', url, { qr: fresh.data.tickets[0].qr }, { token: door })).data.result, 'ok');
  // El titular nuevo recibe un enlace a su boleta.
  const mail = db.one(`SELECT body_text FROM emails WHERE to_email = 'nuevo@correo.example'`);
  const link = mail.body_text.match(/#boleta\?id=([^&]+)&token=(\w+)/);
  const own = await api('GET', `/public/tickets/${link[1]}?token=${link[2]}`);
  assert.equal(own.status, 200);
  assert.equal(own.data.holder.name, 'Nuevo Titular');
  // Sin conexión: sincroniza escaneos en orden; el segundo es duplicado.
  const b3 = await buy(api, ev);
  const sync = await api('POST', `${url}/sync`, { scans: [{ code: b3.order.data.tickets[0].code, scannedAt: '2027-03-12T20:05:00Z', clientId: 2 }, { code: b3.order.data.tickets[0].code, scannedAt: '2027-03-12T20:01:00Z', clientId: 1 }] }, { token: door });
  assert.deepEqual(sync.data.results.map(r => [r.clientId, r.result]), [[1, 'ok'], [2, 'duplicate']]);
});

test('finanzas: T+1 en día hábil, retención hasta después del evento y reverso de transferencia fallida', async () => {
  const org = await makeOrg(api);
  const ev = await makeEvent(api, org, { types: [{ name: 'General', price: 150000, capacity: 100 }], showType: 'conferencia' });
  for (let i = 0; i < 3; i++) await buy(api, ev, { items: [{ ticketTypeId: ev.tts[0].id, qty: 2 }] });
  const P = `/orgs/${org.orgId}/finance`;
  let bal = (await api('GET', `${P}/balance`, undefined, { token: org.owner })).data;
  const organizerNet = 6 * 150000;
  assert.equal(bal.available, 0);
  assert.equal(bal.holdback, Math.round(2 * 150000 * 0.15) * 3);
  assert.equal(bal.pending + bal.holdback, organizerNet);
  assert.equal((await api('POST', `${P}/payouts`, {}, { token: org.owner })).status, 409);

  clock.advance(5 * 86400e3); // pasa el siguiente día hábil
  try {
    bal = (await api('GET', `${P}/balance`, undefined, { token: org.owner })).data;
    assert.equal(bal.available, organizerNet - bal.holdback);
    const po = await api('POST', `${P}/payouts`, {}, { token: org.owner });
    assert.equal(po.status, 201);
    assert.equal(po.data.amount, bal.available);
    assert.equal((await api('GET', `${P}/balance`, undefined, { token: org.owner })).data.available, 0);
    const ops = await getOps(api);
    await api('POST', `/platform/payouts/${po.data.id}/fail`, { reason: 'Cuenta embargada' }, { token: ops });
    assert.equal((await api('GET', `${P}/balance`, undefined, { token: org.owner })).data.available, bal.available, 'el dinero vuelve al saldo');
  } finally { clock.reset(); }
  clock.advance(Date.parse('2027-03-15T12:00:00Z') - Date.now()); // fin del evento + 2 días
  try {
    const relog = await api('POST', '/auth/login', { email: org.email, password: 'puerta123' }); // la sesión de 7 días ya venció
    bal = (await api('GET', `${P}/balance`, undefined, { token: relog.data.token })).data;
    assert.equal(bal.holdback, 0);
    assert.equal(bal.available, organizerNet);
  } finally { clock.reset(); }
});

test('anticipos: límite según nivel de riesgo y bloqueados para organizaciones nuevas', async () => {
  const org = await makeOrg(api, { riskTier: 'standard' });
  const ev = await makeEvent(api, org, { types: [{ name: 'General', price: 200000, capacity: 100 }], showType: 'conferencia' });
  for (let i = 0; i < 5; i++) await buy(api, ev, { items: [{ ticketTypeId: ev.tts[0].id, qty: 2 }] });
  const A = `/orgs/${org.orgId}/events/${ev.id}/advance`;
  const q = (await api('GET', A, undefined, { token: org.owner })).data;
  assert.equal(q.limitPct, 0.4);
  assert.equal(q.maxAmount, Math.floor(2000000 * 0.4));
  assert.equal((await api('POST', A, { amount: q.maxAmount + 1 }, { token: org.owner })).status, 409);
  const ok = await api('POST', A, { amount: 500000 }, { token: org.owner });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.fee, 7500);
  assert.equal(ok.data.net, 492500);
  const q2 = (await api('GET', A, undefined, { token: org.owner })).data;
  assert.equal(q2.maxAmount, 800000 - 500000);
  const bal = (await api('GET', `/orgs/${org.orgId}/finance/balance`, undefined, { token: org.owner })).data;
  assert.equal(bal.advancesOutstanding, 500000);

  const fresh = await makeOrg(api, { riskTier: 'new' });
  const ev2 = await makeEvent(api, fresh, { showType: 'conferencia' });
  await buy(api, ev2);
  const q3 = (await api('GET', `/orgs/${fresh.orgId}/events/${ev2.id}/advance`, undefined, { token: fresh.owner })).data;
  assert.equal(q3.maxAmount, 0);
  assert.ok(q3.reasons.length);
});

test('campañas: marketing solo a quien autorizó y respeta la baja; operacional a todos los compradores', async () => {
  const org = await makeOrg(api);
  const ev = await makeEvent(api, org);
  await buy(api, ev, { marketingConsent: true, buyer: { email: 'si@correo.example' } });
  await buy(api, ev, { marketingConsent: true, buyer: { email: 'baja@correo.example' } });
  await buy(api, ev, { marketingConsent: false, buyer: { email: 'no@correo.example' } });
  const { unsubscribeSig } = await import('../src/services/email.js');
  const u = await fetch(`${s.base}/public/unsubscribe?o=${org.orgId}&e=baja@correo.example&s=${unsubscribeSig(org.orgId, 'baja@correo.example')}`);
  assert.equal(u.status, 200);
  const C = `/orgs/${org.orgId}/campaigns`;
  const mk = await api('POST', C, { category: 'marketing', subject: 'Nueva fecha', body: 'Hola {{nombre}}, abrimos preventa.', segment: { type: 'event_buyers', eventId: ev.id } }, { token: org.owner });
  assert.equal(mk.data.recipients, 1);
  const op = await api('POST', C, { category: 'operational', subject: 'Cambio de puerta', body: 'Entra por la puerta 3.', segment: { type: 'event_buyers', eventId: ev.id } }, { token: org.owner });
  assert.equal(op.data.recipients, 3);
  const badSeg = await api('POST', C, { category: 'operational', subject: 'x', body: 'y', segment: { type: 'org_buyers' } }, { token: org.owner });
  assert.equal(badSeg.status, 422);
  await api('POST', `${C}/${mk.data.id}/send`, {}, { token: org.owner });
  await api('POST', `${C}/${op.data.id}/send`, {}, { token: org.owner });
  await drain();
  const sent = db.all('SELECT to_email, campaign_id, body_text FROM emails WHERE campaign_id IN (?, ?)', mk.data.id, op.data.id);
  assert.deepEqual(sent.filter(e => e.campaign_id === mk.data.id).map(e => e.to_email), ['si@correo.example']);
  assert.match(sent.find(e => e.campaign_id === mk.data.id).body_text, /Hola Valentina/);
  assert.match(sent.find(e => e.campaign_id === mk.data.id).body_text, /unsubscribe/);
  assert.equal(sent.filter(e => e.campaign_id === op.data.id).length, 3);
  const detail = await api('GET', `${C}/${mk.data.id}`, undefined, { token: org.owner });
  assert.equal(detail.data.status, 'sent');
  assert.equal(detail.data.sent, 1);
});

test('estadísticas en tiempo real por SSE: llega un evento al vender', async () => {
  const org = await makeOrg(api);
  const ev = await makeEvent(api, org);
  const ctrl = new AbortController();
  const res = await fetch(`${s.base}/orgs/${org.orgId}/events/${ev.id}/stats/stream?access_token=${org.owner}`, { signal: ctrl.signal });
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const readUntil = async n => { while ((buf.match(/event: stats/g) || []).length < n) buf += dec.decode((await reader.read()).value); };
  await readUntil(1);
  await buy(api, ev);
  await readUntil(2);
  const last = buf.trim().split('\n\n').filter(b => b.startsWith('event: stats')).pop();
  const data = JSON.parse(last.split('data: ')[1]);
  assert.equal(data.tickets.sold, 1);
  assert.ok(data.money.collected > 0);
  ctrl.abort();
});
