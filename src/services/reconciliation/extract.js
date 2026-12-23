import { askClaude, askClaudeWithImage } from '../claude.js';
import { mediaTypeFor } from '../claudeImage.js';
import { FileExtractError } from '../fileExtractor.js';
import { textoDePdf } from '../parsers/pdfTexto.js';
import { parseStatementText, reconcileAmbiguousSplit, checkIntegrity } from '../parsers/statementParser.js';
const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'gif'];
export const RECON_DET_MIN_CONFIDENCE = 0.6;
export const RECON_DET_MAX_UNPARSED_RATIO = 0.4;
export const LLM_MAX_ATTEMPTS = 2;
export const LLM_MAX_CHARS = 12000;
export function deterministicIsGoodEnough(diagnostics, integrity) {
  if (!diagnostics) return false;
  if (integrity && integrity.ok === false) return false;
  if (integrity && integrity.ok === true) return true;
  const cand = diagnostics.candidate_lines || 0;
  if (cand === 0) return false;
  const unparsedRatio = (diagnostics.unparsed?.length || 0) / cand;
  return diagnostics.confidence >= RECON_DET_MIN_CONFIDENCE && unparsedRatio <= RECON_DET_MAX_UNPARSED_RATIO;
}
const LINE_TYPES = new Set(['consumo', 'cuota', 'cargo', 'pago', 'ajuste']);
function toStatementLine(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const description = raw.description == null ? '' : String(raw.description).trim();
  const amountArs = Number(raw.amount_ars);
  if (!description && !Number.isFinite(amountArs)) return null;
  let lineType = String(raw.line_type || 'consumo').toLowerCase();
  if (!LINE_TYPES.has(lineType)) lineType = 'consumo';
  const originCurrency = String(raw.origin_currency || 'ARS').toUpperCase() === 'USD' ? 'USD' : 'ARS';
  const line = {
    date: raw.date ? String(raw.date).slice(0, 10) : null,
    description,
    amount_ars: Number.isFinite(amountArs) ? amountArs : null,
    amount_usd: raw.amount_usd == null ? null : Number(raw.amount_usd),
    origin_currency: originCurrency,
    line_type: lineType,
    installment_current: raw.installment_current == null ? null : Number(raw.installment_current),
    installment_total: raw.installment_total == null ? null : Number(raw.installment_total),
    holder_name: raw.holder_name ? String(raw.holder_name).trim() : null,
    raw_text: raw.raw_text ? String(raw.raw_text) : null,
  };
  if (!Number.isFinite(line.amount_usd)) line.amount_usd = null;
  if (!Number.isFinite(line.installment_current)) line.installment_current = null;
  if (!Number.isFinite(line.installment_total)) line.installment_total = null;
  return line;
}
function excludePayments(lines, { fromModel = false } = {}) {
  return lines.filter((l) => {
    if (!l) return false;
    if (l.line_type === 'pago') return false;
    if (fromModel && l.amount_ars != null && l.amount_ars < 0) return false;
    return true;
  });
}
function buildPrompt(text, year) {
  return `Sos un asistente financiero. Analizá el siguiente RESUMEN DE TARJETA DE CRÉDITO y extraé
TODAS las líneas del período para poder CONCILIAR (cruzar contra lo ya cargado). A diferencia de una
carga normal, acá SÍ tenés que capturar impuestos, intereses, comisiones y cargos (NO los ignores).

CLASIFICÁ cada línea con "line_type":
- "consumo" : compra/consumo común.
- "cuota"   : consumo en cuotas (informá installment_current y installment_total).
- "cargo"   : impuesto, IVA, percepción, seguro, comisión, mantenimiento, "GENERAL".
- "pago"    : "Pago de tu tarjeta" / pagos / devoluciones (montos negativos).
- "ajuste"  : notas de crédito u otros ajustes.

REGLAS:
- Devolvé SOLO un JSON object con la forma { "lines": [...], "declared_subtotals": {...} }.
- date: YYYY-MM-DD (si falta el año usá ${year}).
- amount_ars: número positivo en pesos (los pagos/devoluciones pueden ir negativos).
- origin_currency: "USD" si el consumo es en dólares (marcá amount_usd con el monto en USD), sino "ARS".
- holder_name: titular/adicional de la línea si figura, sino null.
- NO incluyas el "Total a pagar" como una línea (arrastra saldo anterior).
- declared_subtotals: los TOTALES que el propio resumen declara, si los ves:
  { "consumos": n, "cuotas": n, "cargos": n, "impuestos": n, "total_periodo": n }. Omití los que no veas.

ESQUEMA de cada línea:
{"date":"YYYY-MM-DD","description":"...","amount_ars":1234.56,"amount_usd":null,"origin_currency":"ARS","line_type":"consumo","installment_current":null,"installment_total":null,"holder_name":null}

RESUMEN A ANALIZAR:
${text}

Respondé SOLO con el JSON object:`;
}
function parseModelJson(raw) {
  if (raw == null) return null;
  const s = String(raw);
  try {
    return JSON.parse(s);
  } catch (_) {}
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      return JSON.parse(s.slice(start, end + 1));
    } catch (_) {}
  }
  return null;
}
export async function extractStatement(file, opts = {}) {
  if (globalThis.__RECON_EXTRACT_MOCK__) {
    const mock = await globalThis.__RECON_EXTRACT_MOCK__(file);
    const lines = (mock?.statement_lines || []).map(toStatementLine).filter(Boolean);
    return {
      statement_lines: excludePayments(lines, {
        fromModel: true,
      }),
      declared_subtotals: mock?.declared_subtotals || {},
    };
  }
  if (!file || !file.buffer) throw new FileExtractError('Archivo requerido', 400);
  const ext = (file.originalname || '').split('.').pop().toLowerCase();
  const year = new Date().getFullYear();
  const period = opts.period || null;
  try {
    if (IMAGE_EXTS.includes(ext)) {
      let raw;
      try {
        raw = await askClaudeWithImage({
          buffer: file.buffer,
          mediaType: mediaTypeFor(ext),
          prompt: buildPrompt('(el resumen está en la imagen adjunta)', year),
        });
      } catch (e) {
        if (e instanceof FileExtractError) throw e;
        throw new FileExtractError('No se pudo leer la imagen del resumen. Probá con el PDF.', 503);
      }
      return {
        ...finalize(parseModelJson(raw)),
        extraction: {
          mode: 'llm',
          reason: 'imagen_sin_capa_de_texto',
        },
      };
    }
    let text;
    if (ext === 'pdf') {
      const data = await textoDePdf(file.buffer);
      text = data.text;
      if (!text || text.trim().length < 20) throw new FileExtractError('No se pudo extraer texto del PDF', 400);
    } else {
      text = file.buffer.toString('utf8');
      if (!text || !text.trim()) throw new FileExtractError('El archivo está vacío', 400);
    }
    const det = parseStatementText(text, {
      period,
    });
    const split = reconcileAmbiguousSplit(det.statement_lines, det.declared_subtotals);
    const integrity = checkIntegrity(det.statement_lines, det.declared_subtotals);
    if (deterministicIsGoodEnough(det.diagnostics, integrity)) {
      return {
        statement_lines: excludePayments(det.statement_lines),
        declared_subtotals: det.declared_subtotals,
        extraction: {
          mode: 'deterministic',
          diagnostics: det.diagnostics,
          integrity,
          split_corrections: split.corrections || [],
        },
      };
    }
    let lastErr = null;
    for (let attempt = 1; attempt <= LLM_MAX_ATTEMPTS; attempt++) {
      try {
        const raw = await askClaude(buildPrompt(text.slice(0, LLM_MAX_CHARS), year), {
          timeout: 180000,
        });
        const parsed = finalize(parseModelJson(raw));
        const llmIntegrity = checkIntegrity(
          parsed.statement_lines,
          parsed.declared_subtotals || det.declared_subtotals,
        );
        if (llmIntegrity.ok !== false) {
          return {
            ...parsed,
            declared_subtotals:
              parsed.declared_subtotals && Object.keys(parsed.declared_subtotals).length
                ? parsed.declared_subtotals
                : det.declared_subtotals,
            extraction: {
              mode: 'llm_fallback',
              attempt,
              deterministic_diagnostics: det.diagnostics,
              integrity: llmIntegrity,
              truncated: text.length > LLM_MAX_CHARS,
              chars_dropped: Math.max(0, text.length - LLM_MAX_CHARS),
            },
          };
        }
        lastErr = `la lectura no cuadra con los totales del resumen (delta $${llmIntegrity.delta})`;
      } catch (e) {
        lastErr = e?.message || 'fallo del lector';
      }
    }
    const noLeidas = det.diagnostics.unparsed.length;
    throw new FileExtractError(
      `No pude leer este resumen de forma confiable después de ${LLM_MAX_ATTEMPTS} intentos` +
        (noLeidas ? ` (${noLeidas} línea(s) sin interpretar)` : '') +
        `. ${lastErr ? 'Último problema: ' + lastErr + '. ' : ''}` +
        'Probá con el CSV que exporta el homebanking, o cargá los consumos a mano.',
      422,
    );
  } catch (e) {
    if (e instanceof FileExtractError) throw e;
    throw new FileExtractError('No se pudo procesar el archivo', 400);
  }
}
function finalize(parsed) {
  if (!parsed || typeof parsed !== 'object') {
    throw new FileExtractError('No se pudo leer el resumen (respuesta ilegible del lector).', 503);
  }
  const rawLines = Array.isArray(parsed.lines) ? parsed.lines : Array.isArray(parsed) ? parsed : [];
  const lines = rawLines.map(toStatementLine).filter(Boolean);
  return {
    statement_lines: excludePayments(lines, {
      fromModel: true,
    }),
    declared_subtotals:
      parsed.declared_subtotals && typeof parsed.declared_subtotals === 'object' ? parsed.declared_subtotals : {},
  };
}
