import { one, all, run, tx } from '../db.js';
import { config } from '../config.js';
import { id, token, sha256, now, nowIso, hashPassword, verifyPassword, slugify, randomCode } from '../lib/util.js';
import { addDays } from '../lib/dates.js';
import { fail, HttpError } from '../lib/http.js';
import { can, permissionsFor, ROLE_LABELS } from './rbac.js';
import { audit } from './audit.js';
import { queueEmail } from './email.js';

export function createSession(userId) {
  const t = token();
  run('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?,?,?,?)',
    sha256(t), userId, new Date(now().getTime() + config.sessionTtlHours * 3600e3).toISOString(), nowIso());
  return t;
}

export function register({ name, email, password, orgName, nit }) {
  if (one('SELECT 1 FROM users WHERE email = ?', email)) fail(409, 'email_taken', 'Ya existe una cuenta con ese correo. Inicia sesión.');
  return tx(() => {
    const userId = id('usr');
    const orgId = id('org');
    const ts = nowIso();
    run('INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?,?,?,?,?)', userId, email, name, hashPassword(password), ts);
    let slug = slugify(orgName) || 'organizacion';
    if (one('SELECT 1 FROM organizations WHERE slug = ?', slug)) slug = `${slug}-${randomCode(4).toLowerCase()}`;
    run('INSERT INTO organizations (id, name, slug, nit, created_at) VALUES (?,?,?,?,?)', orgId, orgName, slug, nit ?? null, ts);
    run('INSERT INTO memberships (org_id, user_id, role, created_at) VALUES (?,?,?,?)', orgId, userId, 'owner', ts);
    audit({ orgId, user: { id: userId } }, 'org.created', 'organization', orgId);
    return { token: createSession(userId), user: { id: userId, name, email }, orgId };
  });
}

export function login({ email, password }) {
  const u = one('SELECT * FROM users WHERE email = ?', email);
  if (!u || !verifyPassword(password, u.password_hash)) fail(401, 'invalid_credentials', 'Correo o contraseña incorrectos.');
  return { token: createSession(u.id), user: { id: u.id, name: u.name, email: u.email } };
}

export function logout(t) { run('DELETE FROM sessions WHERE token_hash = ?', sha256(t)); }

export function userFromToken(t) {
  if (!t) return null;
  const row = one(`SELECT u.id, u.name, u.email, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`, sha256(t));
  if (!row || row.expires_at < nowIso()) return null;
  return { id: row.id, name: row.name, email: row.email, isPlatformAdmin: config.platformAdmins.includes(row.email.toLowerCase()) };
}

export function me(user) {
  const orgs = all(`SELECT o.id, o.name, o.slug, m.role FROM memberships m JOIN organizations o ON o.id = m.org_id WHERE m.user_id = ? ORDER BY o.name`, user.id)
    .map(o => ({ id: o.id, name: o.name, slug: o.slug, role: o.role, roleLabel: ROLE_LABELS[o.role], permissions: permissionsFor(o.role) }));
  return { user, organizations: orgs };
}

/* ---------- Middleware de autorización ---------- */
export function authMiddleware(ctx) {
  const opts = ctx.route.opts;
  const h = ctx.req.headers.authorization || '';
  const bearer = h.startsWith('Bearer ') ? h.slice(7) : (opts.sse ? ctx.query.access_token || null : null);
  ctx.user = userFromToken(bearer);
  ctx.token = bearer;
  if (opts.auth === 'none' || opts.auth === 'promoter' || opts.auth === 'webhook') return;
  if (!ctx.user) throw new HttpError(401, 'unauthenticated', 'Inicia sesión para continuar.');
  if (opts.auth === 'platform' && !ctx.user.isPlatformAdmin) throw new HttpError(403, 'forbidden', 'Solo el equipo de la plataforma puede hacer esto.');
  if (ctx.params.orgId) {
    const m = one('SELECT m.role, o.* FROM memberships m JOIN organizations o ON o.id = m.org_id WHERE m.org_id = ? AND m.user_id = ?', ctx.params.orgId, ctx.user.id);
    if (!m) throw new HttpError(404, 'not_found', 'La organización no existe o no tienes acceso.');
    ctx.role = m.role;
    const { role, ...org } = m;
    ctx.org = org;
    if (opts.perm && !can(ctx.role, opts.perm)) {
      audit(ctx, 'access.denied', 'permission', opts.perm);
      throw new HttpError(403, 'forbidden', `Tu rol (${ROLE_LABELS[ctx.role]}) no tiene permiso para esto.`, { required: opts.perm });
    }
  }
}

/* ---------- Equipo ---------- */
export function listMembers(orgId) {
  const members = all(`SELECT u.id, u.name, u.email, m.role, m.created_at FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? ORDER BY m.created_at`, orgId)
    .map(m => ({ userId: m.id, name: m.name, email: m.email, role: m.role, roleLabel: ROLE_LABELS[m.role], since: m.created_at }));
  const invitations = all(`SELECT id, email, role, expires_at, created_at FROM invitations WHERE org_id = ? AND accepted_at IS NULL AND expires_at > ?`, orgId, nowIso())
    .map(i => ({ id: i.id, email: i.email, role: i.role, roleLabel: ROLE_LABELS[i.role], expiresAt: i.expires_at }));
  return { members, invitations };
}

export function invite(ctx, { email, role }) {
  if (role === 'owner') fail(422, 'invalid_role', 'Solo puede haber un Owner. Invita como Admin, Staff o Solo Check-in.');
  if (one('SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? AND u.email = ?', ctx.org.id, email)) fail(409, 'already_member', 'Esa persona ya es parte del equipo.');
  const t = token();
  const invId = id('inv');
  run('INSERT INTO invitations (id, org_id, email, role, token_hash, invited_by, expires_at, created_at) VALUES (?,?,?,?,?,?,?,?)',
    invId, ctx.org.id, email, role, sha256(t), ctx.user.id, addDays(nowIso(), 7), nowIso());
  queueEmail({ orgId: ctx.org.id, to: email, template: 'team_invitation', kind: 'transactional',
    data: { orgName: ctx.org.name, inviter: ctx.user.name, roleLabel: ROLE_LABELS[role], link: `${config.publicBaseUrl}/#aceptar?token=${t}` }, dedupeKey: `invite:${invId}` });
  audit(ctx, 'team.invited', 'invitation', invId, { email, role });
  return { id: invId, email, role, token: config.env === 'production' ? undefined : t };
}

export function acceptInvitation({ token: t, name, password }) {
  const inv = one('SELECT * FROM invitations WHERE token_hash = ?', sha256(t));
  if (!inv || inv.accepted_at || inv.expires_at < nowIso()) fail(410, 'invitation_invalid', 'La invitación venció o ya se usó. Pide una nueva.');
  return tx(() => {
    let u = one('SELECT * FROM users WHERE email = ?', inv.email);
    if (!u) {
      if (!name || !password) fail(422, 'validation_failed', 'Escribe tu nombre y una contraseña para crear la cuenta.');
      const uid = id('usr');
      run('INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?,?,?,?,?)', uid, inv.email, name, hashPassword(password), nowIso());
      u = { id: uid, name, email: inv.email };
    }
    run('INSERT OR IGNORE INTO memberships (org_id, user_id, role, created_at) VALUES (?,?,?,?)', inv.org_id, u.id, inv.role, nowIso());
    run('UPDATE invitations SET accepted_at = ? WHERE id = ?', nowIso(), inv.id);
    audit({ orgId: inv.org_id, user: u }, 'team.joined', 'user', u.id, { role: inv.role });
    return { token: createSession(u.id), user: { id: u.id, name: u.name, email: u.email }, orgId: inv.org_id };
  });
}

export function changeRole(ctx, userId, role) {
  const m = one('SELECT role FROM memberships WHERE org_id = ? AND user_id = ?', ctx.org.id, userId);
  if (!m) fail(404, 'not_found', 'Esa persona no es parte del equipo.');
  if (m.role === 'owner') fail(422, 'owner_locked', 'El rol del Owner no se puede cambiar.');
  if (role === 'owner') fail(422, 'invalid_role', 'Solo puede haber un Owner.');
  run('UPDATE memberships SET role = ? WHERE org_id = ? AND user_id = ?', role, ctx.org.id, userId);
  audit(ctx, 'team.role_changed', 'user', userId, { from: m.role, to: role });
  return { userId, role, roleLabel: ROLE_LABELS[role] };
}

export function removeMember(ctx, userId) {
  const m = one('SELECT role FROM memberships WHERE org_id = ? AND user_id = ?', ctx.org.id, userId);
  if (!m) fail(404, 'not_found', 'Esa persona no es parte del equipo.');
  if (m.role === 'owner') fail(422, 'owner_locked', 'No puedes quitar al Owner.');
  run('DELETE FROM memberships WHERE org_id = ? AND user_id = ?', ctx.org.id, userId);
  audit(ctx, 'team.removed', 'user', userId);
}
