import { one, all, run } from '../db.js';
import { id, nowIso, emitEventChange } from '../lib/util.js';
import { verifyQr, publicKeyPem } from './tickets.js';

/**
 * Check-in atómico: la boleta se marca con un UPDATE condicionado a que siga vigente,
 * sin uso previo y con la misma versión del QR. Dos puertas que escanean el mismo QR
 * al mismo tiempo: solo una recibe "ok"; la otra, "duplicate" con la hora y puerta del primero.
 */
export function scan({ event, qr, code, gate = null, device = null, userId = null, scannedAt = null }) {
  const at = scannedAt || nowIso();
  let ticket = null, payload = null;
  if (qr) {
    payload = verifyQr(qr);
    if (!payload) return log(event, null, code, 'invalid', { gate, device, userId, at }, 'QR inválido o adulterado.');
    ticket = one('SELECT * FROM tickets WHERE id = ?', payload.t);
  } else if (code) {
    ticket = one('SELECT * FROM tickets WHERE code = ?', String(code).trim().toUpperCase());
  }
  if (!ticket) return log(event, null, code, 'invalid', { gate, device, userId, at }, 'La boleta no existe.');
  if (ticket.event_id !== event.id) return log(event, ticket, ticket.code, 'wrong_event', { gate, device, userId, at }, 'La boleta es de otro evento.');
  if (ticket.status !== 'valid') return log(event, ticket, ticket.code, 'revoked', { gate, device, userId, at }, ticket.status === 'refunded' ? 'La boleta fue reembolsada.' : 'La boleta fue anulada.');
  if (payload && payload.v !== ticket.version) return log(event, ticket, ticket.code, 'revoked', { gate, device, userId, at }, 'Este QR es de una versión anterior: la boleta cambió de titular.');

  const r = run(`UPDATE tickets SET checked_in_at = ?, checked_in_gate = ?, checked_in_by = ? WHERE id = ? AND status = 'valid' AND checked_in_at IS NULL`, at, gate, userId, ticket.id);
  if (!r.changes) {
    const t = one('SELECT checked_in_at, checked_in_gate FROM tickets WHERE id = ?', ticket.id);
    return log(event, ticket, ticket.code, 'duplicate', { gate, device, userId, at }, `Ya entró${t.checked_in_gate ? ` por ${t.checked_in_gate}` : ''}.`, { firstAt: t.checked_in_at, firstGate: t.checked_in_gate });
  }
  emitEventChange(event.id, 'checkin');
  return log(event, ticket, ticket.code, 'ok', { gate, device, userId, at }, 'Puede entrar.');
}

function log(event, ticket, code, result, { gate, device, userId, at }, message, extra = {}) {
  run(`INSERT INTO checkins (id, ticket_id, event_id, code, result, gate, device, user_id, scanned_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    id('chk'), ticket?.id ?? null, event.id, code ?? null, result, gate, device, userId, at, nowIso());
  const tt = ticket ? one('SELECT name FROM ticket_types WHERE id = ?', ticket.ticket_type_id) : null;
  return { result, ok: result === 'ok', message, ticket: ticket ? { code: ticket.code, holderName: ticket.holder_name, typeName: tt?.name, holderDocNumber: ticket.holder_doc_number } : null, ...extra };
}

/** Lista para validar sin internet: llave pública + boletas vigentes (sin montos ni correos). */
export function manifest(event) {
  return {
    eventId: event.id, generatedAt: nowIso(), publicKey: publicKeyPem(),
    tickets: all(`SELECT t.id, t.code, t.version, t.holder_name, t.checked_in_at, tt.name AS type_name FROM tickets t JOIN ticket_types tt ON tt.id = t.ticket_type_id WHERE t.event_id = ? AND t.status = 'valid'`, event.id)
      .map(t => ({ id: t.id, code: t.code, version: t.version, holderName: t.holder_name, typeName: t.type_name, checkedInAt: t.checked_in_at })),
    revoked: all(`SELECT id FROM tickets WHERE event_id = ? AND status != 'valid'`, event.id).map(t => t.id),
  };
}

/** Sincroniza escaneos hechos sin conexión, en orden cronológico. */
export function syncScans({ event, scans, userId }) {
  const sorted = [...scans].sort((a, b) => String(a.scannedAt).localeCompare(String(b.scannedAt)));
  return sorted.map(s => ({ clientId: s.clientId ?? null, ...scan({ event, qr: s.qr, code: s.code, gate: s.gate, device: s.device, userId, scannedAt: s.scannedAt }) }));
}

export function checkinStats(eventId) {
  const r = one(`SELECT COUNT(*) AS total, SUM(CASE WHEN checked_in_at IS NOT NULL THEN 1 ELSE 0 END) AS inside FROM tickets WHERE event_id = ? AND status = 'valid'`, eventId);
  const byGate = all(`SELECT checked_in_gate AS gate, COUNT(*) AS n FROM tickets WHERE event_id = ? AND checked_in_at IS NOT NULL GROUP BY checked_in_gate`, eventId);
  const recent = all(`SELECT c.result, c.code, c.gate, c.scanned_at, t.holder_name FROM checkins c LEFT JOIN tickets t ON t.id = c.ticket_id WHERE c.event_id = ? ORDER BY c.scanned_at DESC LIMIT 20`, eventId)
    .map(c => ({ result: c.result, code: c.code, gate: c.gate, holderName: c.holder_name, at: c.scanned_at }));
  return { valid: r.total, inside: r.inside || 0, byGate, recent };
}
