import { run, all } from '../db.js';
import { id, nowIso, json } from '../lib/util.js';

export function audit(ctx, action, entity, entityId, data) {
  run('INSERT INTO audit_log (id, org_id, user_id, action, entity, entity_id, data, ip, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    id('aud'), ctx?.org?.id ?? ctx?.orgId ?? null, ctx?.user?.id ?? null, action, entity ?? null, entityId ?? null,
    data ? JSON.stringify(data) : null, ctx?.ip ?? null, nowIso());
}

export function listAudit(orgId, limit = 200) {
  return all(`SELECT a.*, u.name AS user_name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
              WHERE a.org_id = ? ORDER BY a.created_at DESC LIMIT ?`, orgId, limit)
    .map(a => ({ id: a.id, action: a.action, entity: a.entity, entityId: a.entity_id, user: a.user_name, data: json(a.data), ip: a.ip, createdAt: a.created_at }));
}
