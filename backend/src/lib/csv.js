/** CSV compatible con Excel en español: BOM UTF-8, separador ";" y CRLF. */
export function toCsv(rows) {
  const cell = v => {
    if (v == null) return '';
    let s = String(v);
    // Evita inyección de fórmulas al abrir el archivo en Excel o Sheets.
    if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '﻿' + rows.map(r => r.map(cell).join(';')).join('\r\n') + '\r\n';
}
