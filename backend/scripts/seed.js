/**
 * Datos de ejemplo iguales a los del diseño (diseno/index.html): Ruido Blanco Producciones,
 * su equipo, Avenged Sevenfold, Kanye West, Travis Scott y Mapalé, promotores y ventas.
 * Las ventas pasan por el flujo real (apartado → checkout → webhook firmado), así que
 * inventario, libro contable, boletas y correos quedan coherentes.
 *
 *   npm run seed            borra data/puerta.db y lo vuelve a crear
 */
import fs from 'node:fs';
process.env.EMAIL_TRANSPORT ??= 'none';
const { config } = await import('../src/config.js');
const db = await import('../src/db.js');
const { clock } = await import('../src/lib/util.js');
const auth = await import('../src/services/auth.js');
const ev = await import('../src/services/events.js');
const inv = await import('../src/services/inventory.js');
const orders = await import('../src/services/orders.js');
const promoters = await import('../src/services/promoters.js');
const refunds = await import('../src/services/refunds.js');
const { handlePaymentWebhook, sandboxEvent } = await import('../src/services/webhooks.js');
const { registerJobs } = await import('../src/app.js');
const { drain } = await import('../src/services/jobs.js');
const { validateDocument } = await import('../src/lib/validate.js');

for (const suffix of ['', '-wal', '-shm']) fs.rmSync(config.dbPath + suffix, { force: true });
db.openDb(config.dbPath);
registerJobs();

/* ---------- Organización y equipo ---------- */
const nit = validateDocument('NIT', '901458732').number;
const reg = auth.register({ name: 'Laura Restrepo', email: 'laura@ruidoblanco.co', password: 'puerta123', orgName: 'Ruido Blanco Producciones S.A.S.', nit });
const orgId = reg.orgId;
db.run(`UPDATE organizations SET kyc_status = 'verified', risk_tier = 'standard', bank_account = ? WHERE id = ?`,
  JSON.stringify({ bank: 'Bancolombia', type: 'corriente', number: '69012345678', holder: 'Ruido Blanco Producciones S.A.S.', holderDoc: nit }), orgId);
let org = db.one('SELECT * FROM organizations WHERE id = ?', orgId);
const owner = db.one('SELECT id, name, email FROM users WHERE email = ?', 'laura@ruidoblanco.co');
const ctx = { org, user: owner, ip: '127.0.0.1' };

for (const [name, email, role] of [['Andrés Mosquera', 'andres@ruidoblanco.co', 'admin'], ['Camila Rentería', 'camila@ruidoblanco.co', 'staff'], ['Puerta 2, Movistar Arena', 'puerta2@ruidoblanco.co', 'checkin']]) {
  const i = auth.invite(ctx, { email, role });
  auth.acceptInvitation({ token: i.token, name, password: 'puerta123' });
}

/* ---------- Eventos ---------- */
const EVENTS = [
  { code: 'A7X', name: 'Avenged Sevenfold', subtitle: 'En concierto', venue: 'Movistar Arena', city: 'Bogotá', startsAt: '2027-03-12T20:00', endsAt: '2027-03-12T23:30', doorsAt: '2027-03-12T18:00', minAge: 14, showType: 'musica', pulepCode: 'AVS731', slug: 'avenged-sevenfold-bogota',
    description: 'Heavy metal desde Huntington Beach, California. Puertas a las 6:00 p. m. La pista es de pie; las tribunas tienen silla numerada.',
    sales: '2026-10-20T10:00', tiers: [['Platinum', 890000, 600], ['Preferencial', 520000, 2400], ['General pista', 340000, 5000], ['Tribuna', 210000, 4000]],
    codes: [{ code: 'FANCLUB', kind: 'percent', value: 10, maxUses: 500, endsAt: '2027-01-31T23:59' }],
    refund: { type: 'before_event', hoursBefore: 72, penaltyPct: 10, refundServiceFee: false }, orders: 140 },
  { code: 'YE', name: 'Kanye West', subtitle: 'Una sola fecha en Colombia', venue: 'Estadio El Campín', city: 'Bogotá', startsAt: '2027-04-24T19:00', endsAt: '2027-04-24T23:00', doorsAt: '2027-04-24T16:00', minAge: 16, showType: 'musica', pulepCode: 'KWB204', slug: 'kanye-west-bogota',
    description: 'Escenario central en el campo, con visión de 360 grados. Puertas a las 4:00 p. m. Las localidades de campo son de pie.',
    sales: '2026-11-20T10:00', tiers: [['VIP campo', 1200000, 2000], ['Campo', 650000, 14000], ['Occidental', 560000, 9000], ['Oriental', 480000, 9000], ['Norte y Sur', 260000, 8000]],
    codes: [{ code: 'BANCO15', kind: 'percent', value: 15, maxUses: 2000, endsAt: '2026-12-20T23:59', tier: 'Campo' }], orders: 110 },
  { code: 'TRV', name: 'Travis Scott', subtitle: 'En vivo en Medellín', venue: 'Estadio Atanasio Girardot', city: 'Medellín', startsAt: '2027-05-15T20:00', endsAt: '2027-05-15T23:30', doorsAt: '2027-05-15T17:00', minAge: 16, showType: 'musica', pulepCode: 'TSM558', slug: 'travis-scott-medellin',
    description: 'El Rage Pit es la zona de pie junto al escenario, con cupo limitado. Puertas a las 5:00 p. m. Preventa el 10 de diciembre a las 10:00 a. m.',
    sales: '2026-12-10T10:00', tiers: [['Rage Pit', 980000, 3000], ['Campo', 590000, 14000], ['Tribuna', 320000, 22000]], codes: [], orders: 0 },
  { code: 'MAP', name: 'Mapalé', subtitle: 'Danza contemporánea del Caribe', venue: 'Sala Candelaria 42', city: 'Bogotá', startsAt: '2027-02-13T20:00', endsAt: '2027-02-13T21:15', doorsAt: '2027-02-13T19:30', minAge: 12, showType: 'danza', pulepCode: 'KTR482', slug: 'mapale-bogota',
    description: 'Compañía Tambó Danza lleva el mapalé, el bullerengue y la chalupa al lenguaje de la danza contemporánea. 75 minutos, sin intermedio.',
    sales: '2026-11-01T10:00', tiers: [['Palco VIP', 240000, 40], ['Platea preferencial', 180000, 260], ['Platea', 120000, 700], ['Balcón', 65000, 600, '2026-11-15T10:00']],
    codes: [{ code: 'PREVENTA20', kind: 'percent', value: 20, maxUses: 120, endsAt: '2026-12-15T23:59' }, { code: 'ESTUDIANTE', kind: 'percent', value: 30, maxUses: 200, endsAt: '2027-02-12T23:59', tier: 'Balcón' }],
    form: { mode: 'custom', requireDocument: true, requireAge: true, extraFields: [{ label: '¿Cómo te enteraste del evento?', type: 'select', options: ['Redes sociales', 'Radio', 'Un amigo', 'Otro'] }] },
    refund: { type: 'before_event', hoursBefore: 48, penaltyPct: 0, refundServiceFee: false }, orders: 70 },
];

const created = [];
for (const d of EVENTS) {
  const e = ev.createEvent(ctx, { ...d, salesStart: d.sales, salesEnd: d.startsAt.slice(0, 11) + '18:00' });
  const tts = d.tiers.map(([name, price, capacity, salesStart], i) => ev.createTicketType(ctx, e, { name, price, capacity, sort: i, maxPerOrder: 6, ...(salesStart ? { salesStart } : {}) }));
  for (const c of d.codes) ev.createPromo(ctx, e, { ...c, ticketTypeIds: c.tier ? [tts.find(t => t.name === c.tier).id] : null });
  if (d.form) ev.setForm(ctx, e, d.form);
  if (d.refund) ev.setRefundPolicy(ctx, e, d.refund);
  created.push({ e: ev.publishEvent(ctx, db.one('SELECT * FROM events WHERE id = ?', e.id)), tts, d });
}

/* ---------- Promotores ---------- */
const promoterTokens = [];
for (const [name, ref, commissionPct] of [['Colectivo Caribe Sur', 'caribesur', 10], ['Valentina Ospina', 'vale-ospina', 8], ['Metal Bogotá Fanclub', 'metalbogota', 12], ['Radio Candela 98.4', 'candela984', 5]]) {
  const p = promoters.createPromoter(ctx, { name, ref, commissionPct, email: `${ref}@promotores.example` });
  promoterTokens.push([name, p.dashboardToken]);
}

/* ---------- Ventas simuladas por el flujo real ---------- */
const FIRST = ['Valentina', 'Santiago', 'Mariana', 'Sebastián', 'Isabella', 'Mateo', 'Daniela', 'Samuel', 'Sofía', 'Nicolás', 'Juliana', 'Alejandro', 'Laura', 'Camilo', 'Paula', 'Andrés', 'Natalia', 'Felipe', 'Manuela', 'Juan José'];
const LAST = ['Gómez', 'Rodríguez', 'Martínez', 'López', 'García', 'Hernández', 'Ramírez', 'Torres', 'Mosquera', 'Rentería', 'Ospina', 'Restrepo', 'Cárdenas', 'Palacios', 'Mena', 'Zapata', 'Valencia', 'Arango'];
let seed = 42;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const pick = a => a[Math.floor(rnd() * a.length)];
let n = 0;

for (const { e, tts, d } of created) {
  if (!d.orders) continue;
  const event = db.one('SELECT * FROM events WHERE id = ?', e.id);
  const visits = {};
  for (let i = 0; i < d.orders; i++) {
    // Reparte las compras en los últimos 10 días, con más ventas recientes.
    const back = Math.floor(Math.pow(rnd(), 1.6) * 10 * 86400e3);
    clock.reset(); clock.advance(-back);
    const weights = tts.map((t, k) => (k + 1) * (t.capacity > 1000 ? 2 : 1));
    let r = rnd() * weights.reduce((a, b) => a + b, 0), idx = 0;
    while ((r -= weights[idx]) > 0) idx++;
    const tt = tts[Math.min(idx, tts.length - 1)];
    if (tt.sales_start && Date.parse(tt.sales_start) > Date.now() - back) { clock.reset(); continue; }
    const qty = 1 + Math.floor(rnd() * (tt.price > 600000 ? 2 : 4));
    const ref = rnd() < 0.35 ? pick(['caribesur', 'vale-ospina', 'metalbogota', 'candela984']) : null;
    if (ref) visits[ref] = (visits[ref] || 0) + 1;
    const promoCode = d.codes.length && rnd() < 0.15 ? d.codes[0].code : null;
    const buyerName = `${pick(FIRST)} ${pick(LAST)} ${pick(LAST)}`;
    const email = `${buyerName.split(' ')[0].toLowerCase().normalize('NFD').replace(/[^a-z]/g, '')}.${++n}@correo.example`;
    try {
      const hold = inv.createHold({ event, org, items: [{ ticketTypeId: tt.id, qty }], promoCode, ref });
      const attendees = event.form_mode === 'custom' ? Array.from({ length: qty }, (_, k) => ({
        fullName: k === 0 ? buyerName : `${pick(FIRST)} ${pick(LAST)}`, docType: 'CC', docNumber: String(1000000000 + Math.floor(rnd() * 99999999)),
        age: 18 + Math.floor(rnd() * 40), answers: { como_te_enteraste_del_evento: pick(['Redes sociales', 'Radio', 'Un amigo', 'Otro']) } })) : undefined;
      const co = orders.checkout({ event, org, holdId: hold.id, body: { buyer: { name: buyerName, email }, attendees, dataConsent: true, marketingConsent: rnd() < 0.55 } });
      if (co.payment.required) {
        const { body, headers } = sandboxEvent('payment.approved', { reference: co.payment.reference, amount: co.payment.amount, currency: 'COP', method: pick(['CARD', 'PSE', 'NEQUI']) });
        handlePaymentWebhook('sandbox', body, headers);
      }
    } catch (err) { if (!err.status) throw err; }
  }
  clock.reset();
  // Visitas a los enlaces de promotores (además de las que terminaron en compra).
  for (const [ref, c] of Object.entries(visits)) for (let k = 0; k < c * 9; k++) promoters.recordVisit(event, ref);
}
clock.reset();

// Un reembolso por la regla del evento, para que Finanzas tenga un movimiento de devolución.
const a7x = created[0].e;
const someOrder = db.one(`SELECT * FROM orders WHERE event_id = ? AND status = 'paid' ORDER BY paid_at LIMIT 1`, a7x.id);
if (someOrder) refunds.createRefund({ order: someOrder, kind: 'policy', penaltyPct: 10, includeFee: false, reason: 'Solicitud del comprador' });
await drain(5000);

/* ---------- Resumen ---------- */
const sum = db.one(`SELECT COUNT(*) AS orders, SUM(total) AS total FROM orders WHERE status IN ('paid','partially_refunded')`);
const tickets = db.one(`SELECT COUNT(*) AS n FROM tickets WHERE status = 'valid'`).n;
console.log(`\nBase lista en ${config.dbPath}`);
console.log(`Organización: ${org.name} (NIT ${nit})`);
console.log(`Órdenes pagadas: ${sum.orders} · boletas vigentes: ${tickets} · recaudo: $${(sum.total || 0).toLocaleString('es-CO')}`);
console.log('\nUsuarios (contraseña: puerta123):');
for (const [r, e] of [['Owner', 'laura@ruidoblanco.co'], ['Admin', 'andres@ruidoblanco.co'], ['Staff', 'camila@ruidoblanco.co'], ['Solo Check-in', 'puerta2@ruidoblanco.co']]) console.log(`  ${r.padEnd(14)} ${e}`);
console.log('\nTableros de promotores (GET /api/promoter/me con X-Promoter-Token):');
for (const [name, t] of promoterTokens) console.log(`  ${name.padEnd(24)} ${t}`);
console.log(`\nID de la organización: ${orgId}\n`);
db.closeDb();
