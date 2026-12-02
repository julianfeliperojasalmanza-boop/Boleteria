import { one, all, run, tx } from '../db.js';
import { id, nowIso, json } from '../lib/util.js';
import { fail, notFound } from '../lib/http.js';
import { V } from '../lib/validate.js';
import { queueEmail, unsubscribeSig } from './email.js';
import { enqueue } from './jobs.js';
import { audit } from './audit.js';

/**
 * Campañas (broadcast).
 *  operational  aviso sobre un evento a quienes tienen boleta (cambio de hora, puertas, clima).
 *               No exige consentimiento de marketing, pero solo se puede enviar a compradores
 *               del evento y no debe usarse para promocionar otros eventos.
 *  marketing    promoción. Solo a quienes autorizaron recibir publicidad y no se han dado de baja.
 *
 * Segmentos: { type: 'event_buyers', eventId, ticketTypeIds? } | { type: 'event_checked_in', eventId }
 *            | { type: 'org_buyers' } (solo marketing)
 */
function readSegment(orgId, category, seg) {
  if (!seg || typeof seg !== 'object') fail(422, 'validation_failed', 'Define el segmento.', { segment: 'Obligatorio.' });
  const types = category === 'operational' ? ['event_buyers', 'event_checked_in'] : ['event_buyers', 'event_checked_in', 'org_buyers'];
  if (!types.includes(seg.type)) fail(422, 'validation_failed', `Segmento inválido para ${category}. Usa: ${types.join(', ')}.`, { 'segment.type': 'Inválido.' });
  if (seg.type !== 'org_buyers') {
    if (!one('SELECT 1 FROM events WHERE id = ? AND org_id = ?', seg.eventId, orgId)) fail(422, 'validation_failed', 'El evento del segmento no existe.', { 'segment.eventId': 'No existe.' });
  }
  const out = { type: seg.type };
  if (seg.eventId) out.eventId = seg.eventId;
  if (Array.isArray(seg.ticketTypeIds) && seg.ticketTypeIds.length) out.ticketTypeIds = seg.ticketTypeIds.map(String);
  return out;
}

/** Destinatarios únicos por correo. */
export function resolveRecipients(orgId, category, seg) {
  const p = [orgId];
  let sql = `SELECT DISTINCT o.buyer_email AS email, o.buyer_name AS name FROM orders o JOIN tickets t ON t.order_id = o.id AND t.status = 'valid' WHERE o.org_id = ?`;
  if (seg.eventId) { sql += ' AND o.event_id = ?'; p.push(seg.eventId); }
  if (seg.ticketTypeIds) { sql += ` AND t.ticket_type_id IN (${seg.ticketTypeIds.map(() => '?').join(',')})`; p.push(...seg.ticketTypeIds); }
  if (seg.type === 'event_checked_in') sql += ' AND t.checked_in_at IS NOT NULL';
  if (category === 'marketing') sql += ' AND o.marketing_consent = 1 AND NOT EXISTS (SELECT 1 FROM unsubscribes u WHERE u.org_id = o.org_id AND u.email = lower(o.buyer_email))';
  const seen = new Map();
  for (const r of all(sql, ...p)) if (!seen.has(r.email.toLowerCase())) seen.set(r.email.toLowerCase(), r);
  return [...seen.values()];
}

export function serializeCampaign(c) {
  return { id: c.id, eventId: c.event_id, category: c.category, subject: c.subject, body: c.body, segment: json(c.segment), status: c.status, scheduledAt: c.scheduled_at, recipients: c.recipients, sent: c.sent_count, createdAt: c.created_at, sentAt: c.sent_at };
}

export function createCampaign(ctx, body) {
  const v = new V(body);
  const category = v.oneOf('category', ['operational', 'marketing'], { required: true });
  const subject = v.str('subject', { required: true, max: 150 });
  const text = v.str('body', { required: true, max: 20000 });
  const scheduledAt = v.date('scheduledAt');
  v.done();
  const seg = readSegment(ctx.org.id, category, body.segment);
  const cid = id('cmp');
  run(`INSERT INTO campaigns (id, org_id, event_id, category, subject, body, segment, status, scheduled_at, recipients, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    cid, ctx.org.id, seg.eventId ?? null, category, subject, text, JSON.stringify(seg), 'draft', scheduledAt ?? null,
    resolveRecipients(ctx.org.id, category, seg).length, ctx.user.id, nowIso());
  audit(ctx, 'campaign.created', 'campaign', cid, { category, segment: seg });
  return one('SELECT * FROM campaigns WHERE id = ?', cid);
}

export function getCampaign(orgId, cid) {
  const c = one('SELECT * FROM campaigns WHERE id = ? AND org_id = ?', cid, orgId);
  if (!c) notFound('La campaña');
  return c;
}

export function previewCampaign(c) {
  const rec = resolveRecipients(c.org_id, c.category, json(c.segment));
  return { recipients: rec.length, sample: rec.slice(0, 5).map(r => r.email.replace(/^(.{2}).*(@.*)$/, '$1•••$2')) };
}

/** Envía ya o programa. El envío real lo hace el trabajo `campaign_send` en lotes. */
export function sendCampaign(ctx, c, { scheduledAt } = {}) {
  if (!['draft', 'scheduled'].includes(c.status)) fail(409, 'campaign_closed', 'La campaña ya se envió o se canceló.');
  const at = scheduledAt || c.scheduled_at;
  if (at && at > nowIso()) {
    run(`UPDATE campaigns SET status = 'scheduled', scheduled_at = ? WHERE id = ?`, at, c.id);
    audit(ctx, 'campaign.scheduled', 'campaign', c.id, { at });
  } else {
    run(`UPDATE campaigns SET status = 'sending' WHERE id = ?`, c.id);
    enqueue('campaign_send', { campaignId: c.id }, { uniqueKey: `campaign:${c.id}` });
    audit(ctx, 'campaign.sent', 'campaign', c.id);
  }
  return one('SELECT * FROM campaigns WHERE id = ?', c.id);
}

export function cancelCampaign(ctx, c) {
  const r = run(`UPDATE campaigns SET status = 'cancelled' WHERE id = ? AND status IN ('draft','scheduled')`, c.id);
  if (!r.changes) fail(409, 'campaign_closed', 'Solo se cancelan campañas en borrador o programadas.');
  audit(ctx, 'campaign.cancelled', 'campaign', c.id);
}

/** Trabajo: encola un correo por destinatario. La clave de deduplicación evita repetidos si el trabajo se reintenta. */
export function campaignSendJob({ campaignId }) {
  const c = one('SELECT * FROM campaigns WHERE id = ?', campaignId);
  if (!c || c.status !== 'sending') return;
  const rec = resolveRecipients(c.org_id, c.category, json(c.segment));
  tx(() => {
    for (const r of rec) {
      queueEmail({ orgId: c.org_id, eventId: c.event_id, campaignId: c.id, to: r.email, template: 'campaign', kind: c.category,
        data: { subject: c.subject, body: c.body.replace(/\{\{\s*nombre\s*\}\}/gi, r.name.split(' ')[0]) }, dedupeKey: `campaign:${c.id}:${r.email.toLowerCase()}` });
    }
    run(`UPDATE campaigns SET status = 'sent', recipients = ?, sent_at = ? WHERE id = ?`, rec.length, nowIso(), c.id);
  });
}

/** Trabajo recurrente: campañas programadas que ya vencieron. */
export function dispatchScheduledCampaigns() {
  for (const c of all(`SELECT id FROM campaigns WHERE status = 'scheduled' AND scheduled_at <= ?`, nowIso())) {
    run(`UPDATE campaigns SET status = 'sending' WHERE id = ? AND status = 'scheduled'`, c.id);
    enqueue('campaign_send', { campaignId: c.id }, { uniqueKey: `campaign:${c.id}` });
  }
}

export function unsubscribe({ o, e, s }) {
  if (!o || !e || !s || unsubscribeSig(o, e) !== s) fail(400, 'bad_link', 'El enlace para darse de baja no es válido.');
  run('INSERT OR IGNORE INTO unsubscribes (org_id, email, created_at) VALUES (?,?,?)', o, String(e).toLowerCase(), nowIso());
  return { ok: true };
}

export function campaignStats(c) {
  const rows = all('SELECT status, COUNT(*) AS n FROM emails WHERE campaign_id = ? GROUP BY status', c.id);
  return Object.fromEntries(rows.map(r => [r.status, r.n]));
}
