import { test } from 'node:test';
import assert from 'node:assert/strict';
import './helpers.js';
import { priceCart, uvtFor } from '../src/lib/pricing.js';
import { nitCheckDigit, validateDocument } from '../src/lib/validate.js';
import { colombianHolidays, nextBusinessDay, isBusinessDay } from '../src/lib/dates.js';
import { toCsv } from '../src/lib/csv.js';

const org = { fee_pct: 0.08, fee_fixed: 1900 };
const tt = (id, price) => ({ id, name: id, price });
const ev = (show_type, starts_at = '2026-06-01T01:00:00.000Z') => ({ show_type, starts_at });

test('cargo por servicio: 8 % + $1.900 por boleta, IVA incluido y separado', () => {
  const p = priceCart({ event: ev('conferencia'), org, items: [{ ticketType: tt('gen', 100000), qty: 2 }] });
  assert.equal(p.totals.faceNet, 200000);
  assert.equal(p.totals.feeTotal, 2 * (8000 + 1900));
  assert.equal(p.totals.feeNet + p.totals.feeIva, p.totals.feeTotal);
  assert.equal(p.lines[0].units[0].feeNet, Math.round(9900 / 1.19)); // 8319
  assert.equal(p.totals.total, 200000 + 19800);
  assert.equal(p.totals.parafiscal, 0);
});

test('boletas gratis no pagan cargo por servicio', () => {
  const p = priceCart({ event: ev('teatro'), org, items: [{ ticketType: tt('free', 0), qty: 3 }] });
  assert.equal(p.totals.total, 0);
});

test('parafiscal 10 % solo en artes escénicas con precio >= 3 UVT', () => {
  const threshold = 3 * 52374; // UVT 2026
  const music = priceCart({ event: ev('musica'), org, items: [{ ticketType: tt('vip', threshold), qty: 1 }, { ticketType: tt('gen', threshold - 1), qty: 1 }] });
  assert.equal(music.lines.find(l => l.ticketTypeId === 'vip').parafiscal, Math.round(threshold * 0.1));
  assert.equal(music.lines.find(l => l.ticketTypeId === 'gen').parafiscal, 0);
  assert.equal(music.parafiscal.threshold, threshold);
  const sport = priceCart({ event: ev('deporte'), org, items: [{ ticketType: tt('vip', 900000), qty: 1 }] });
  assert.equal(sport.totals.parafiscal, 0);
});

test('UVT: año sin valor publicado usa el último conocido y queda marcado provisional', () => {
  assert.deepEqual(uvtFor('2026-05-01T12:00:00Z'), { year: 2026, value: 52374, provisional: false });
  const y27 = uvtFor('2027-03-13T01:00:00Z');
  assert.equal(y27.provisional, true);
  assert.equal(y27.value, 52374);
});

test('código porcentual se aplica por boleta y el fijo se prorratea sin perder pesos', () => {
  const pct = priceCart({ event: ev('musica'), org, items: [{ ticketType: tt('a', 100000), qty: 2 }], promo: { code: 'X', kind: 'percent', value: 15, ticket_type_ids: null } });
  assert.equal(pct.totals.discount, 30000);
  assert.equal(pct.lines[0].units[0].feeTotal, Math.round(85000 * 0.08) + 1900); // el cargo se calcula sobre el valor con descuento
  const fixed = priceCart({ event: ev('musica'), org, items: [{ ticketType: tt('a', 100000), qty: 1 }, { ticketType: tt('b', 50000), qty: 2 }], promo: { code: 'Y', kind: 'fixed', value: 10001, ticket_type_ids: null } });
  assert.equal(fixed.totals.discount, 10001);
  const only = priceCart({ event: ev('musica'), org, items: [{ ticketType: tt('a', 100000), qty: 1 }], promo: { code: 'Z', kind: 'percent', value: 50, ticket_type_ids: JSON.stringify(['b']) } });
  assert.equal(only.promo.applied, false);
  assert.equal(only.totals.discount, 0);
});

test('NIT: dígito de verificación DIAN', () => {
  assert.equal(nitCheckDigit('890903938'), 8); // Bancolombia
  assert.equal(nitCheckDigit('860002964'), 4); // Banco de Bogotá
  assert.deepEqual(validateDocument('NIT', '890.903.938-8'), { number: '890903938-8' });
  assert.match(validateDocument('NIT', '890903938-1').error, /dígito de verificación/);
  assert.match(validateDocument('CC', '12ab').error, /dígitos/);
  assert.deepEqual(validateDocument('CC', '1.020.304.050'), { number: '1020304050' });
});

test('festivos de Colombia y siguiente día hábil', () => {
  const h26 = colombianHolidays(2026);
  for (const d of ['2026-01-01', '2026-01-12', '2026-03-23', '2026-04-02', '2026-04-03', '2026-05-18', '2026-06-08', '2026-06-15', '2026-06-29', '2026-07-20', '2026-08-07', '2026-08-17', '2026-10-12', '2026-11-02', '2026-11-16', '2026-12-08', '2026-12-25']) {
    assert.ok(h26.has(d), `${d} debería ser festivo`);
  }
  assert.equal(h26.size, 18);
  assert.equal(isBusinessDay('2026-12-07'), true);
  // Viernes 4 dic 2026 (tarde en Bogotá) → lunes 7
  assert.equal(nextBusinessDay('2026-12-04T22:00:00Z'), '2026-12-07T05:00:00.000Z');
  // Lunes 7 dic → miércoles 9 (el 8 es festivo)
  assert.equal(nextBusinessDay('2026-12-07T15:00:00Z'), '2026-12-09T05:00:00.000Z');
  // 11 p. m. del jueves en Bogotá ya es viernes en UTC; debe contar el jueves local → viernes
  assert.equal(nextBusinessDay('2026-12-11T04:00:00Z'), '2026-12-11T05:00:00.000Z');
});

test('CSV: BOM, punto y coma, comillas y protección contra fórmulas', () => {
  const csv = toCsv([['Nombre', 'Nota'], ['Ana; María', '=HYPERLINK("x")'], ['Juan "J"', -5]]);
  assert.ok(csv.startsWith('﻿'));
  assert.ok(csv.includes('"Ana; María"'));
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`));
  assert.ok(csv.includes('"Juan ""J""";-5'));
});
