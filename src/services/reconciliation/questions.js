export { OTROS_CATEGORY_ID } from '../lote/filas.js';
const CARGO_HINTS = [
  /seguro/i,
  /comisi[oó]n/i,
  /\biva\b/i,
  /percepci[oó]n/i,
  /impuesto/i,
  /sellado/i,
  /general/i,
  /mantenimiento/i,
  /renovaci[oó]n/i,
];
function fmtArs(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '$0';
  return '$' + Math.round(Math.abs(v)).toLocaleString('es-AR');
}
export function looksLikeCharge(description) {
  const s = String(description || '');
  return CARGO_HINTS.some((re) => re.test(s));
}
export function deriveQuestions(statementLines = [], chosenPm = null, userCards = [], cardHints = null) {
  const questions = [];
  const lines = Array.isArray(statementLines) ? statementLines : [];
  for (const line of lines) {
    const isCargo = line.line_type === 'cargo' || looksLikeCharge(line.description);
    if (!isCargo) continue;
    questions.push({
      type: 'ambiguous_charge',
      prompt: `Hay un cargo administrativo de ${fmtArs(line.amount_ars)} ("${String(line.description || '').trim()}"). ¿Lo cargo como gasto?`,
      options: [
        {
          value: 'otros',
          label: 'Sí, en Otros',
          default: true,
        },
        {
          value: 'category',
          label: 'Elegir otra categoría',
        },
        {
          value: 'skip',
          label: 'Omitir',
        },
      ],
      line_ref: {
        description: line.description,
        date: line.date,
        amount_ars: line.amount_ars,
      },
    });
  }
  return questions;
}
