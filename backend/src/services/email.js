import fs from 'node:fs';
import path from 'node:path';
import { one, run } from '../db.js';
import { config } from '../config.js';
import { id, nowIso, hmac } from '../lib/util.js';
import { enqueue } from './jobs.js';

const COP = n => '$' + Math.round(n).toLocaleString('es-CO');
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtDate = iso => new Date(iso).toLocaleString('es-CO', { timeZone: 'America/Bogota', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' });

/** Plantillas: cada una devuelve asunto, texto plano y líneas para el HTML. */
const TEMPLATES = {
  order_confirmation: d => ({
    subject: `Compra confirmada: ${d.eventName}`,
    lines: [
      `Hola ${d.buyerName},`,
      `Tu compra ${d.orderNumber} para ${d.eventName} quedó confirmada.`,
      `${fmtDate(d.startsAt)} en ${d.venue}.`,
      ...d.items.map(i => `${i.qty} × ${i.name}: ${COP(i.faceNet)}`),
      `Valor de las boletas: ${COP(d.faceNet)}`,
      ...(d.discount ? [`Descuento aplicado: ${COP(d.discount)}`] : []),
      `Cargo por servicio (incluye IVA): ${COP(d.feeTotal)}`,
      `Total pagado: ${COP(d.total)}`,
      `Las boletas te llegan en un correo aparte. También puedes verlas aquí: ${d.orderLink}`,
      `PULEP ${d.pulep || 'pendiente'}. Si el evento se cancela, te devolvemos el valor total, incluido el cargo por servicio.`,
    ],
  }),
  ticket_delivery: d => ({
    subject: `Tus boletas para ${d.eventName}`,
    lines: [
      `Hola ${d.name},`,
      `Estas son tus boletas para ${d.eventName}, ${fmtDate(d.startsAt)} en ${d.venue}.`,
      ...d.tickets.map(t => `${t.typeName} a nombre de ${t.holderName}. Código ${t.code}.`),
      `Muestra el QR en la puerta desde este enlace: ${d.orderLink}`,
      `Cada QR sirve una sola vez. Si alguien más lo escanea antes, la puerta lo marcará como duplicado.`,
    ],
  }),
  ticket_reissued: d => ({
    subject: `Boleta actualizada: ${d.eventName}`,
    lines: [`Hola ${d.name},`, `La boleta ${d.code} de ${d.eventName} ahora está a nombre de ${d.holderName}.`, `El QR anterior ya no sirve. Usa el nuevo desde: ${d.orderLink}`],
  }),
  refund_issued: d => ({
    subject: `Reembolso de ${COP(d.total)}: ${d.eventName}`,
    lines: [
      `Hola ${d.buyerName},`,
      `Te devolvimos ${COP(d.total)} de la compra ${d.orderNumber} (${d.eventName}).`,
      `Valor de boletas: ${COP(d.face)}. Cargo por servicio: ${COP(d.fee)}.`,
      `El dinero vuelve al mismo medio de pago. Según tu banco, puede tardar hasta 15 días hábiles en verse.`,
      ...(d.tickets?.length ? [`Estas boletas quedaron anuladas: ${d.tickets.join(', ')}.`] : []),
    ],
  }),
  event_cancelled: d => ({
    subject: `Evento cancelado: ${d.eventName}. Te devolvemos todo`,
    lines: [
      `Hola ${d.buyerName},`,
      `${d.eventName}, programado para ${fmtDate(d.startsAt)}, fue cancelado.`,
      ...(d.reason ? [`Motivo informado por el organizador: ${d.reason}`] : []),
      `No tienes que hacer nada: el reembolso total, incluido el cargo por servicio, ya está en proceso. Te avisamos cuando se complete.`,
    ],
  }),
  order_unfulfillable: d => ({
    subject: `No pudimos completar tu compra: ${d.eventName}`,
    lines: [`Hola ${d.buyerName},`, `Tu pago llegó después de que se agotaran las boletas que tenías apartadas para ${d.eventName}.`, `Te devolvimos el total (${COP(d.total)}) al mismo medio de pago.`],
  }),
  event_reminder: d => ({
    subject: `Mañana: ${d.eventName}`,
    lines: [`Hola ${d.name},`, `Te esperamos ${fmtDate(d.startsAt)} en ${d.venue}.`, ...(d.doorsAt ? [`Las puertas abren a las ${new Date(d.doorsAt).toLocaleTimeString('es-CO', { timeZone: 'America/Bogota', hour: 'numeric', minute: '2-digit' })}.`] : []), `Ten tus boletas a mano: ${d.orderLink}`],
  }),
  team_invitation: d => ({
    subject: `${d.inviter} te invitó a ${d.orgName} en Puerta`,
    lines: [`Hola,`, `${d.inviter} te invitó al equipo de ${d.orgName} con el rol ${d.roleLabel}.`, `Acepta la invitación aquí (vence en 7 días): ${d.link}`],
  }),
  payout_paid: d => ({
    subject: `Te pagamos ${COP(d.net)}`,
    lines: [`Hola,`, `Enviamos ${COP(d.net)} a ${d.bank}.`, `Concepto: ${d.kind === 'advance' ? 'anticipo' : 'liquidación'}${d.fee ? `, costo ${COP(d.fee)}` : ''}.`],
  }),
  campaign: d => ({ subject: d.subject, lines: d.body.split(/\n{2,}/) }),
};

function render(template, data) {
  const t = TEMPLATES[template];
  if (!t) throw new Error(`Plantilla desconocida: ${template}`);
  const { subject, lines } = t(data);
  const footer = data.unsubscribeLink ? [`Para dejar de recibir estos correos: ${data.unsubscribeLink}`] : [];
  const text = [...lines, '', ...footer].join('\n\n');
  const html = `<!doctype html><html lang="es"><body style="margin:0;background:#ffffff;font-family:Poppins,Arial,sans-serif;color:#191717">
<div style="max-width:560px;margin:0 auto;padding:28px 24px;border-top:6px solid #db0d15">
<h1 style="font-family:'Bebas Neue',Impact,sans-serif;font-weight:400;font-size:32px;line-height:1;margin:0 0 18px">${esc(subject)}</h1>
${lines.map(l => `<p style="font-size:14px;line-height:1.6;margin:0 0 12px">${esc(l).replace(/(https?:\/\/\S+)/g, '<a href="$1" style="color:#db0d15">$1</a>')}</p>`).join('\n')}
${footer.length ? `<p style="font-size:12px;color:rgba(25,23,23,.64);margin-top:24px"><a href="${esc(data.unsubscribeLink)}" style="color:rgba(25,23,23,.64)">Dejar de recibir estos correos</a></p>` : ''}
</div></body></html>`;
  return { subject, text, html };
}

export const unsubscribeSig = (orgId, email) => hmac(`unsub:${orgId}:${email.toLowerCase()}`).slice(0, 32);
export const unsubscribeLink = (orgId, email) =>
  `${config.publicBaseUrl}/api/public/unsubscribe?o=${encodeURIComponent(orgId)}&e=${encodeURIComponent(email)}&s=${unsubscribeSig(orgId, email)}`;

/**
 * Encola un correo. Los transaccionales siempre salen; los de marketing respetan las bajas.
 * `dedupeKey` evita enviar dos veces el mismo correo si un webhook o un trabajo se repite.
 */
export function queueEmail({ orgId = null, eventId = null, campaignId = null, to, template, data = {}, kind = 'transactional', dedupeKey }) {
  if (kind === 'marketing' && orgId) data = { ...data, unsubscribeLink: unsubscribeLink(orgId, to) };
  const { subject, text, html } = render(template, data);
  let status = 'queued';
  if (kind === 'marketing' && orgId && one('SELECT 1 FROM unsubscribes WHERE org_id = ? AND email = ?', orgId, to.toLowerCase())) status = 'skipped';
  const eid = id('eml');
  const r = run(`INSERT OR IGNORE INTO emails (id, org_id, event_id, campaign_id, to_email, template, kind, subject, body_text, body_html, status, dedupe_key, created_at)
                 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, eid, orgId, eventId, campaignId, to, template, kind, subject, text, html, status, dedupeKey ?? null, nowIso());
  if (!r.changes) return null;
  if (status === 'queued') enqueue('send_email', { emailId: eid }, { maxAttempts: 6 });
  return eid;
}

/* ---------- Transportes ---------- */
const transports = {
  async log(e) {
    const dir = path.join(config.dataDir, 'outbox');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${e.created_at.replace(/[:.]/g, '-')}_${e.id}.eml`);
    fs.writeFileSync(file, `From: ${config.email.from}\r\nTo: ${e.to_email}\r\nSubject: ${e.subject}\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${e.body_html}`);
    return `file:${path.basename(file)}`;
  },
  async none() { return 'none'; },
  async resend(e) {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.email.resendApiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': e.id },
      body: JSON.stringify({ from: config.email.from, to: [e.to_email], subject: e.subject, html: e.body_html, text: e.body_text }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Resend ${r.status}: ${JSON.stringify(body).slice(0, 300)}`);
    return body.id;
  },
};

export async function sendEmailJob({ emailId }) {
  const e = one('SELECT * FROM emails WHERE id = ?', emailId);
  if (!e || e.status !== 'queued') return;
  const send = transports[config.email.transport] || transports.log;
  try {
    const providerId = await send(e);
    run(`UPDATE emails SET status = 'sent', provider_id = ?, sent_at = ?, error = NULL WHERE id = ?`, providerId, nowIso(), e.id);
    if (e.campaign_id) run('UPDATE campaigns SET sent_count = sent_count + 1 WHERE id = ?', e.campaign_id);
  } catch (err) {
    run(`UPDATE emails SET error = ? WHERE id = ?`, String(err.message).slice(0, 500), e.id);
    throw err; // el worker reintenta con espera creciente
  }
}
export function markEmailFailed(emailId) { run(`UPDATE emails SET status = 'failed' WHERE id = ? AND status = 'queued'`, emailId); }
