import { config } from '../config.js';
import { bogotaParts } from './dates.js';

/** Tipos de espectáculo. Los de artes escénicas (Ley 1493 de 2011) pueden pagar parafiscal. */
export const SHOW_TYPES = {
  musica: { label: 'Música en vivo', performingArts: true },
  teatro: { label: 'Teatro', performingArts: true },
  danza: { label: 'Danza', performingArts: true },
  circo: { label: 'Circo sin animales', performingArts: true },
  magia: { label: 'Magia', performingArts: true },
  conferencia: { label: 'Conferencia o charla', performingArts: false },
  deporte: { label: 'Evento deportivo', performingArts: false },
  feria: { label: 'Feria o exposición', performingArts: false },
  otro: { label: 'Otro', performingArts: false },
};
export const isPerformingArts = t => !!SHOW_TYPES[t]?.performingArts;

/** UVT del año del evento. Si la DIAN no ha publicado ese año, usa la última conocida y lo marca provisional. */
export function uvtFor(dateIso) {
  const year = bogotaParts(dateIso).y;
  if (config.uvt[year]) return { year, value: config.uvt[year], provisional: false };
  const known = Object.keys(config.uvt).map(Number).filter(y => y <= year).sort((a, b) => b - a);
  const y = known[0] ?? Math.min(...Object.keys(config.uvt).map(Number));
  return { year: y, value: config.uvt[y], provisional: true };
}
export function parafiscalInfo(event) {
  const uvt = uvtFor(event.starts_at);
  return {
    applies: isPerformingArts(event.show_type),
    threshold: uvt.value * 3,
    uvt,
    rate: config.parafiscalRate,
  };
}

/** Cargo por servicio de una boleta (IVA incluido) partido en base e IVA. */
export function serviceFee(faceNetUnit, listPrice, org) {
  if (listPrice <= 0) return { total: 0, net: 0, iva: 0 };
  const total = Math.round(faceNetUnit * org.fee_pct) + org.fee_fixed;
  const net = Math.round(total / (1 + config.ivaRate));
  return { total, net, iva: total - net };
}

/**
 * Precio de un carrito. Cada boleta se calcula por separado para que el reembolso parcial
 * y la parafiscal salgan exactos por boleta.
 *  - descuento porcentual: por boleta elegible
 *  - descuento fijo: por orden, prorrateado entre las boletas elegibles
 *  - parafiscal 10 %: si el evento es de artes escénicas y el precio de lista >= 3 UVT,
 *    sobre el valor efectivamente cobrado de la boleta (después del descuento)
 */
export function priceCart({ event, org, items, promo }) {
  const para = parafiscalInfo(event);
  const eligible = tt => !promo || !promo.ticket_type_ids || JSON.parse(promo.ticket_type_ids).includes(tt.id);
  const units = [];
  for (const { ticketType: tt, qty } of items) for (let i = 0; i < qty; i++) units.push({ tt, discount: 0 });

  let promoResult = null;
  if (promo) {
    const elig = units.filter(u => eligible(u.tt) && u.tt.price > 0);
    if (!elig.length) promoResult = { code: promo.code, applied: false, reason: 'El código no aplica a las boletas elegidas.' };
    else {
      if (promo.kind === 'percent') for (const u of elig) u.discount = Math.round(u.tt.price * Math.min(promo.value, 100) / 100);
      else {
        const base = elig.reduce((a, u) => a + u.tt.price, 0);
        const total = Math.min(promo.value, base);
        let given = 0;
        elig.forEach((u, i) => {
          u.discount = i === elig.length - 1 ? total - given : Math.floor(total * u.tt.price / base);
          given += u.discount;
        });
      }
      promoResult = { code: promo.code, applied: true, kind: promo.kind, value: promo.value };
    }
  }

  const lines = new Map();
  for (const u of units) {
    const faceNet = u.tt.price - u.discount;
    const fee = serviceFee(faceNet, u.tt.price, org);
    const paraApplies = para.applies && u.tt.price >= para.threshold;
    const parafiscal = paraApplies ? Math.round(faceNet * para.rate) : 0;
    const unit = { listPrice: u.tt.price, discount: u.discount, faceNet, feeTotal: fee.total, feeNet: fee.net, feeIva: fee.iva, parafiscal };
    if (!lines.has(u.tt.id)) lines.set(u.tt.id, { ticketTypeId: u.tt.id, name: u.tt.name, unitPrice: u.tt.price, qty: 0, subtotal: 0, discount: 0, faceNet: 0, feeTotal: 0, feeNet: 0, feeIva: 0, parafiscal: 0, parafiscalApplies: paraApplies, units: [] });
    const l = lines.get(u.tt.id);
    l.qty++; l.subtotal += u.tt.price; l.discount += u.discount; l.faceNet += faceNet;
    l.feeTotal += fee.total; l.feeNet += fee.net; l.feeIva += fee.iva; l.parafiscal += parafiscal; l.units.push(unit);
  }
  const ls = [...lines.values()];
  const t = k => ls.reduce((a, l) => a + l[k], 0);
  const totals = {
    subtotalFace: t('subtotal'), discount: t('discount'), faceNet: t('faceNet'),
    feeNet: t('feeNet'), feeIva: t('feeIva'), feeTotal: t('feeTotal'), parafiscal: t('parafiscal'),
  };
  totals.total = totals.faceNet + totals.feeTotal;
  return {
    currency: 'COP', lines: ls, totals, promo: promoResult,
    fee: { pct: org.fee_pct, fixedPerTicket: org.fee_fixed, ivaIncluded: true, ivaRate: config.ivaRate },
    parafiscal: { applies: para.applies, threshold: para.threshold, rate: para.rate, uvtYear: para.uvt.year, uvtValue: para.uvt.value, uvtProvisional: para.uvt.provisional, includedInFaceValue: true },
  };
}
