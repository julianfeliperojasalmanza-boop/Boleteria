import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

export const config = {
  root,
  env: env.NODE_ENV || 'development',
  port: num(env.PORT, 4000),
  dataDir: env.DATA_DIR || path.join(root, 'data'),
  dbPath: env.DB_PATH || path.join(root, 'data', 'puerta.db'),
  publicBaseUrl: env.PUBLIC_BASE_URL || env.RENDER_EXTERNAL_URL || 'http://localhost:4000',   // Render la entrega sola
  frontendDir: env.FRONTEND_DIR || path.resolve(root, '..'),   // carpeta principal: index.html + diseno/
  corsOrigins: (env.CORS_ORIGINS || '*').split(',').map(s => s.trim()),
  secret: env.APP_SECRET || 'dev-app-secret-change-me',

  holdTtlMin: num(env.HOLD_TTL_MIN, 10),
  checkoutTtlMin: num(env.CHECKOUT_TTL_MIN, 15),
  sessionTtlHours: num(env.SESSION_TTL_HOURS, 24 * 7),
  maxTicketsPerOrder: num(env.MAX_TICKETS_PER_ORDER, 10),

  // Colombia
  timezoneOffsetMin: -300, // America/Bogota, sin horario de verano
  ivaRate: 0.19,
  parafiscalRate: 0.10,
  // UVT por año gravable. 2026: Res. DIAN 000238 de 2025. Agrega UVT_2027 cuando la DIAN la publique.
  uvt: {
    2025: 49799,
    2026: 52374,
    ...(env.UVT_2027 ? { 2027: Number(env.UVT_2027) } : {}),
  },
  pulepPattern: new RegExp(env.PULEP_PATTERN || '^[A-Z]{3}[0-9]{3}$'),

  payments: {
    provider: env.PAYMENT_PROVIDER || 'sandbox',
    webhookSecret: env.PAYMENT_WEBHOOK_SECRET || 'dev-webhook-secret',
  },
  email: {
    transport: env.EMAIL_TRANSPORT || 'log', // log | resend | none
    from: env.EMAIL_FROM || 'Puerta <boletas@puerta.example>',
    resendApiKey: env.RESEND_API_KEY || '',
    batchPerTick: num(env.EMAIL_BATCH, 50),
  },
  finance: {
    minPayout: num(env.MIN_PAYOUT, 50000),
    holdbackReleaseDays: num(env.HOLDBACK_RELEASE_DAYS, 2),
    advanceFeePct: 0.015,
    // Porcentaje máximo del recaudo neto que se puede anticipar, según el nivel de riesgo.
    advanceTiers: { new: 0, standard: 0.40, trusted: 0.60 },
    advanceMinDaysBeforeEvent: num(env.ADVANCE_MIN_DAYS, 3),
  },
  platformAdmins: (env.PLATFORM_ADMIN_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean),
  worker: env.WORKER !== '0',
  qrPrivateKeyPem: env.QR_PRIVATE_KEY || '',
};

if (config.env === 'production') {
  for (const [k, v] of [['APP_SECRET', config.secret === 'dev-app-secret-change-me'], ['PAYMENT_WEBHOOK_SECRET', config.payments.webhookSecret === 'dev-webhook-secret']]) {
    if (v) throw new Error(`Configura ${k} antes de correr en producción.`);
  }
}
