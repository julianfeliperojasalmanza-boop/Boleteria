import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { one } from '../db.js';
import { config } from '../config.js';
import { randomCode } from '../lib/util.js';

/**
 * QR firmados con Ed25519. La llave privada solo vive en el servidor; los escáneres
 * reciben la pública y pueden validar sin conexión. El QR lleva la versión de la boleta:
 * al cambiar el titular sube la versión y el QR anterior deja de servir.
 */
let privateKey = null, publicKey = null;

function loadKeys() {
  if (privateKey) return;
  if (config.qrPrivateKeyPem) {
    privateKey = crypto.createPrivateKey(config.qrPrivateKeyPem.replace(/\\n/g, '\n'));
  } else if (config.dbPath === ':memory:') {
    privateKey = crypto.generateKeyPairSync('ed25519').privateKey;
  } else {
    const file = path.join(config.dataDir, 'keys', 'qr-ed25519.pem');
    if (fs.existsSync(file)) privateKey = crypto.createPrivateKey(fs.readFileSync(file));
    else {
      privateKey = crypto.generateKeyPairSync('ed25519').privateKey;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    }
  }
  publicKey = crypto.createPublicKey(privateKey);
}

export function publicKeyPem() { loadKeys(); return publicKey.export({ type: 'spki', format: 'pem' }); }

export function signTicket(t) {
  loadKeys();
  const payload = Buffer.from(JSON.stringify({ t: t.id, e: t.event_id, c: t.code, v: t.version }));
  const sig = crypto.sign(null, payload, privateKey);
  return `${payload.toString('base64url')}.${sig.toString('base64url')}`;
}

export function verifyQr(qr) {
  loadKeys();
  const [p, s] = String(qr).split('.');
  if (!p || !s) return null;
  try {
    const payload = Buffer.from(p, 'base64url');
    if (!crypto.verify(null, payload, publicKey, Buffer.from(s, 'base64url'))) return null;
    return JSON.parse(payload.toString('utf8'));
  } catch { return null; }
}

export function newTicketCode(eventCode) {
  for (let i = 0; i < 20; i++) {
    const code = `${eventCode}-${randomCode(6)}`;
    if (!one('SELECT 1 FROM tickets WHERE code = ?', code)) return code;
  }
  throw new Error('No se pudo generar un código de boleta único');
}
