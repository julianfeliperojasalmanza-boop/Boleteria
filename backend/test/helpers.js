// Entorno de prueba: base en memoria, sin correo real, worker apagado (se drena a mano).
process.env.NODE_ENV = 'test';
process.env.DB_PATH ??= ':memory:';
process.env.EMAIL_TRANSPORT = 'none';
process.env.WORKER = '0';
process.env.PLATFORM_ADMIN_EMAILS = 'ops@puerta.example';

const { createApp } = await import('../src/app.js');
const { drain } = await import('../src/services/jobs.js');
const { clock } = await import('../src/lib/util.js');
const db = await import('../src/db.js');
const { sandboxEvent } = await import('../src/services/webhooks.js');

export { drain, clock, db, sandboxEvent };

export async function startServer() {
  const server = createApp({ dbPath: process.env.DB_PATH });
  await new Promise(r => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const api = async (method, path, body, { token, headers = {} } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      body: body === undefined ? undefined : (typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)),
    });
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  };
  return { server, api, base, close: () => new Promise(r => server.close(r)) };
}

let seq = 0;
/** Crea organización (KYC aprobada, cuenta bancaria) con un Owner y devuelve su token. */
export async function makeOrg(api, { riskTier = 'standard' } = {}) {
  const n = ++seq;
  const reg = await api('POST', '/auth/register', { name: 'Laura Restrepo', email: `owner${n}@ruidoblanco.example`, password: 'puerta123', orgName: `Ruido Blanco ${n}` });
  if (reg.status !== 201) throw new Error(JSON.stringify(reg.data));
  const owner = reg.data.token, orgId = reg.data.orgId;
  const ops = await opsToken(api);
  await api('PATCH', `/platform/orgs/${orgId}`, { kycStatus: 'verified', riskTier }, { token: ops });
  await api('PATCH', `/orgs/${orgId}/finance/settings`, { bankAccount: { bank: 'Bancolombia', type: 'ahorros', number: '12345678901', holder: 'Ruido Blanco SAS', holderDoc: '900123456-8' } }, { token: owner });
  return { owner, orgId, email: `owner${n}@ruidoblanco.example` };
}

let opsTok = null;
async function opsToken(api) {
  if (opsTok) return opsTok;
  const r = await api('POST', '/auth/register', { name: 'Operaciones', email: 'ops@puerta.example', password: 'puerta123', orgName: 'Puerta Ops' });
  opsTok = r.data.token;
  return opsTok;
}
export const getOps = opsToken;

/** Agrega a alguien al equipo con un rol y devuelve su token. */
export async function addMember(api, { owner, orgId }, role) {
  const email = `${role}${++seq}@ruidoblanco.example`;
  const inv = await api('POST', `/orgs/${orgId}/team/invitations`, { email, role }, { token: owner });
  if (inv.status !== 201) throw new Error(JSON.stringify(inv.data));
  const acc = await api('POST', '/auth/invitations/accept', { token: inv.data.token, name: `Persona ${role}`, password: 'puerta123' });
  return acc.data.token;
}

/** Evento publicado con tipos de entrada. */
export async function makeEvent(api, { owner, orgId }, { types = [{ name: 'General', price: 180000, capacity: 100 }], showType = 'musica', patch = {} } = {}) {
  const e = await api('POST', `/orgs/${orgId}/events`, { name: `Avenged Sevenfold ${++seq}`, venue: 'Movistar Arena', city: 'Bogotá', startsAt: '2027-03-12T20:00', endsAt: '2027-03-12T23:30', showType, pulepCode: 'AVS731', minAge: 14, ...patch }, { token: owner });
  if (e.status !== 201) throw new Error(JSON.stringify(e.data));
  const tts = [];
  for (const t of types) {
    const r = await api('POST', `/orgs/${orgId}/events/${e.data.id}/ticket-types`, t, { token: owner });
    if (r.status !== 201) throw new Error(JSON.stringify(r.data));
    tts.push(r.data);
  }
  const pub = await api('POST', `/orgs/${orgId}/events/${e.data.id}/publish`, {}, { token: owner });
  if (pub.status !== 200) throw new Error(JSON.stringify(pub.data));
  return { ...pub.data, tts };
}

/** Compra completa por la API pública: apartado → checkout → pago aprobado (sandbox). */
export async function buy(api, event, { items, promoCode, ref, buyer = {}, attendees, marketingConsent = false, approve = true } = {}) {
  const hold = await api('POST', `/public/events/${event.slug}/holds`, { items: items ?? [{ ticketTypeId: event.tts[0].id, qty: 1 }], promoCode, ref });
  if (hold.status !== 201) return { hold };
  const co = await api('POST', `/public/holds/${hold.data.id}/checkout`, {
    buyer: { name: 'Valentina Ospina', email: `comprador${++seq}@correo.example`, ...buyer }, attendees, dataConsent: true, marketingConsent,
  });
  if (co.status !== 201) return { hold, checkout: co };
  let pay = null;
  if (approve && co.data.payment.required) pay = await api('POST', `/sandbox/checkout/${co.data.payment.reference}/approve`, {});
  await drain();
  const order = await api('GET', `/public/orders/${co.data.order.id}?token=${co.data.accessToken}`);
  return { hold, checkout: co, pay, order, token: co.data.accessToken };
}
