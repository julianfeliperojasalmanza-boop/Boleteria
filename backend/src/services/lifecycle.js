import { all, run } from '../db.js';
import { config } from '../config.js';
import { nowIso } from '../lib/util.js';
import { orderLink } from './orders.js';
import { queueEmail } from './email.js';

/** Recordatorio 24 h antes del evento (operacional, solo a compradores con boletas vigentes). */
export function remindersJob() {
  const at = Date.parse(nowIso());
  const from = new Date(at + 23 * 3600e3).toISOString(), to = new Date(at + 25 * 3600e3).toISOString();
  let n = 0;
  for (const e of all(`SELECT * FROM events WHERE status = 'published' AND starts_at BETWEEN ? AND ?`, from, to)) {
    for (const o of all(`SELECT DISTINCT o.* FROM orders o JOIN tickets t ON t.order_id = o.id AND t.status = 'valid' WHERE o.event_id = ?`, e.id)) {
      const id = queueEmail({ orgId: e.org_id, eventId: e.id, to: o.buyer_email, template: 'event_reminder', kind: 'operational', dedupeKey: `reminder:${o.id}`,
        data: { name: o.buyer_name, eventName: e.name, startsAt: e.starts_at, doorsAt: e.doors_at, venue: [e.venue, e.city].filter(Boolean).join(', '), orderLink: orderLink(o) } });
      if (id) n++;
    }
  }
  return n;
}

/** Marca como terminados los eventos cuya hora de fin pasó (o 12 h después del inicio si no tiene fin). */
export function completeFinishedEvents() {
  const at = nowIso();
  const cutoff = new Date(Date.parse(at) - 12 * 3600e3).toISOString();
  return run(`UPDATE events SET status = 'completed', updated_at = ? WHERE status = 'published' AND ((ends_at IS NOT NULL AND ends_at < ?) OR (ends_at IS NULL AND starts_at < ?))`, at, at, cutoff).changes;
}
