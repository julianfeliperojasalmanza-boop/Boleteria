/**
 * Roles y permisos. Coincide con la matriz de la vista "Equipo y roles" del frontend.
 * Los datos financieros (recaudo, saldos, liquidaciones) solo los ven Owner y Admin;
 * la configuración de pagos y el equipo, solo el Owner.
 */
export const ROLES = ['owner', 'admin', 'staff', 'checkin'];
export const ROLE_LABELS = { owner: 'Owner', admin: 'Admin', staff: 'Staff', checkin: 'Solo Check-in' };

const O = 'owner', A = 'admin', S = 'staff', C = 'checkin';
export const PERMISSIONS = {
  'events.read':       { roles: [O, A, S, C], label: 'Ver la lista de eventos' },
  'stats.read':        { roles: [O, A, S],    label: 'Ver el resumen en vivo (sin dinero para Staff)' },
  'events.write':      { roles: [O, A],       label: 'Editar evento, boletas, códigos y formulario' },
  'events.publish':    { roles: [O, A],       label: 'Publicar eventos' },
  'events.cancel':     { roles: [O],          label: 'Cancelar eventos (reembolsa a todos)' },
  'promoters.manage':  { roles: [O, A],       label: 'Gestionar promotores' },
  'campaigns.manage':  { roles: [O, A],       label: 'Enviar campañas de correo' },
  'orders.read':       { roles: [O, A],       label: 'Ver órdenes con montos' },
  'refunds.issue':     { roles: [O, A],       label: 'Emitir reembolsos' },
  'finance.read':      { roles: [O, A],       label: 'Ver saldo, retenciones y movimientos' },
  'finance.manage':    { roles: [O],          label: 'Cambiar cuenta, forma de pago y pedir anticipos' },
  'attendees.read':    { roles: [O, A, S],    label: 'Ver y exportar asistentes' },
  'tickets.manage':    { roles: [O, A],       label: 'Cambiar el titular de una boleta' },
  'tickets.resend':    { roles: [O, A, S],    label: 'Reenviar boletas' },
  'checkin':           { roles: [O, A, S, C], label: 'Hacer check-in' },
  'team.read':         { roles: [O, A],       label: 'Ver el equipo' },
  'team.manage':       { roles: [O],          label: 'Invitar personas y cambiar roles' },
  'org.write':         { roles: [O, A],       label: 'Editar datos de la organización' },
  'audit.read':        { roles: [O],          label: 'Ver el registro de auditoría' },
};

export const can = (role, perm) => !!PERMISSIONS[perm]?.roles.includes(role);
export const permissionsFor = role => Object.keys(PERMISSIONS).filter(p => can(role, p));
export function normalizeRole(r) {
  if (!r) return null;
  const s = String(r).toLowerCase().replace(/[\s_-]/g, '');
  if (s === 'solocheckin' || s === 'checkin') return 'checkin';
  return ROLES.includes(s) ? s : null;
}
export function matrix() {
  return Object.entries(PERMISSIONS).map(([key, p]) => ({ key, label: p.label, roles: Object.fromEntries(ROLES.map(r => [r, p.roles.includes(r)])) }));
}
