import { config } from '../config.js';
import { hmac, safeEqual, randomCode } from '../lib/util.js';
import { fail } from '../lib/http.js';

/**
 * Pasarela de pagos detrás de una interfaz:
 *   createPayment(order) -> { providerRef, checkoutUrl }
 *   refund({ payment, amount }) -> { status: 'succeeded' | 'pending', providerRef }
 *   verifyWebhook(rawBody, headers) -> evento normalizado { id, type, data }
 * Tipos de evento normalizados: payment.approved, payment.declined, refund.succeeded,
 * refund.failed, chargeback.created.
 *
 * Incluye "sandbox" para desarrollo y pruebas. Para producción se agrega un adaptador con la
 * misma interfaz (Wompi, Mercado Pago, Davipay...). Pendiente: confirmar con la pasarela
 * elegida el formato de su firma de eventos y si ofrece dispersión (split) a organizadores.
 */
const sandbox = {
  name: 'sandbox',
  createPayment(order) {
    const providerRef = `sbx_${randomCode(16)}`;
    return { providerRef, checkoutUrl: `${config.publicBaseUrl}/api/sandbox/checkout/${providerRef}` };
  },
  async refund({ amount }) {
    if (amount <= 0) return { status: 'succeeded', providerRef: 'sbx_r_zero' };
    return { status: 'succeeded', providerRef: `sbx_r_${randomCode(12)}` };
  },
  sign(rawBody) { return hmac(rawBody, config.payments.webhookSecret); },
  verifyWebhook(rawBody, headers) {
    const sig = headers['x-signature'];
    if (!sig || !safeEqual(sig, this.sign(rawBody))) fail(401, 'bad_signature', 'Firma del webhook inválida.');
    const evt = JSON.parse(rawBody.toString('utf8'));
    if (!evt.id || !evt.type || !evt.data?.reference) fail(400, 'bad_webhook', 'Evento de webhook incompleto.');
    return evt;
  },
};

const free = {
  name: 'free',
  createPayment() { return { providerRef: `free_${randomCode(16)}`, checkoutUrl: null }; },
  async refund() { return { status: 'succeeded', providerRef: 'free' }; },
};

const providers = { sandbox, free };
export function provider(name = config.payments.provider) {
  const p = providers[name];
  if (!p) throw new Error(`Pasarela no configurada: ${name}`);
  return p;
}
