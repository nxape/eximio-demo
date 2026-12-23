import Anthropic from '@anthropic-ai/sdk';
import db from '../db/connection.js';
import { AGENT_MODEL } from '../config/ai.js';
import { toImageBlock } from './claudeImage.js';
const DEFAULT_CLAUDE_MODEL = AGENT_MODEL;
let _client = null;
function getClient() {
  if (_client) return _client;
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    throw new Error('ANTHROPIC_API_KEY ausente: el servicio de IA no puede llamar a la API de Anthropic.');
  }
  _client = new Anthropic({
    apiKey,
    maxRetries: 2,
    timeout: 180000,
  });
  return _client;
}
function textOf(msg) {
  if (!msg?.content) return '';
  return msg.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('');
}
const EXTRACTION_MAX_TOKENS = 16384;
function maxTokensFor(timeout) {
  return timeout >= 120000 ? EXTRACTION_MAX_TOKENS : 4096;
}
export class TruncatedResponseError extends Error {
  constructor(message, { outputTokens = null, chunkIndex = null } = {}) {
    super(message);
    this.name = 'TruncatedResponseError';
    this.code = 'truncated_response';
    this.outputTokens = outputTokens;
    this.chunkIndex = chunkIndex;
  }
}
function assertNotTruncated(msg, contexto) {
  if (msg?.stop_reason !== 'max_tokens') return;
  const tokens = msg?.usage?.output_tokens ?? null;
  throw new TruncatedResponseError(
    `La respuesta del modelo se truncó por max_tokens al extraer ${contexto}` +
      `${tokens ? ` (${tokens} tokens de salida)` : ''}: el resultado estaría incompleto.`,
    {
      outputTokens: tokens,
    },
  );
}
export async function askClaude(prompt, { timeout = 60000, systemPrompt = null, model = DEFAULT_CLAUDE_MODEL } = {}) {
  if (globalThis.__CLAUDE_MOCK__?.askClaude) {
    return globalThis.__CLAUDE_MOCK__.askClaude(prompt, {
      timeout,
      systemPrompt,
      model,
    });
  }
  const msg = await askClaudeRaw(prompt, {
    timeout,
    systemPrompt,
    model,
  });
  return textOf(msg);
}
async function askClaudeRaw(prompt, { timeout = 60000, systemPrompt = null, model = DEFAULT_CLAUDE_MODEL } = {}) {
  const mock = globalThis.__CLAUDE_MOCK__?.askClaude;
  if (mock) {
    const r = await mock(prompt, {
      timeout,
      systemPrompt,
      model,
    });
    if (r && typeof r === 'object' && '__stop_reason' in r) {
      return {
        content: [
          {
            type: 'text',
            text: String(r.text ?? ''),
          },
        ],
        stop_reason: r.__stop_reason,
        usage: {
          output_tokens: r.__output_tokens ?? null,
        },
      };
    }
    return {
      content: [
        {
          type: 'text',
          text: String(r ?? ''),
        },
      ],
      stop_reason: 'end_turn',
      usage: {},
    };
  }
  return getClient().messages.create(
    {
      model: model || DEFAULT_CLAUDE_MODEL,
      max_tokens: maxTokensFor(timeout),
      ...(systemPrompt
        ? {
            system: systemPrompt,
          }
        : {}),
      messages: [
        {
          role: 'user',
          content: prompt,
        },
      ],
    },
    {
      timeout,
    },
  );
}
function parseJSON(text) {
  const match = text.match(/```(?:json)?\s*([\s\S]*?)```/) || text.match(/(\[[\s\S]*\]|\{[\s\S]*\})/);
  if (match) {
    try {
      return JSON.parse(match[1] || match[0]);
    } catch (_) {}
  }
  try {
    return JSON.parse(text.trim());
  } catch (_) {}
  return null;
}
export async function askClaudeWithImage({ buffer, mediaType, prompt, timeout = 180000 } = {}) {
  const mock = globalThis.__CLAUDE_MOCK__;
  if (mock?.askClaudeWithImage)
    return mock.askClaudeWithImage({
      buffer,
      mediaType,
      prompt,
    });
  if (mock?.askClaude)
    return mock.askClaude(prompt, {
      timeout,
      systemPrompt: null,
      model: DEFAULT_CLAUDE_MODEL,
    });
  const msg = await getClient().messages.create(
    {
      model: DEFAULT_CLAUDE_MODEL,
      max_tokens: EXTRACTION_MAX_TOKENS,
      messages: [
        {
          role: 'user',
          content: [
            toImageBlock(buffer, mediaType),
            {
              type: 'text',
              text: prompt,
            },
          ],
        },
      ],
    },
    {
      timeout,
    },
  );
  assertNotTruncated(msg, 'lectura de un resumen por imagen');
  return textOf(msg);
}
export async function suggestCategory(description, merchant, amountArs) {
  const categories = db
    .prepare('SELECT id, name, parent_id FROM categories ORDER BY parent_id NULLS FIRST, name')
    .all();
  const examples = db
    .prepare(
      'SELECT ce.raw_text, c.name as category FROM correction_examples ce JOIN categories c ON c.id = ce.corrected_category_id ORDER BY ce.created_at DESC LIMIT 10',
    )
    .all();
  const prompt = `Eres un asistente que categoriza gastos. Dado un gasto, sugiere la categoría más apropiada.

CATEGORÍAS DISPONIBLES:
${JSON.stringify(categories)}

${examples.length ? `EJEMPLOS DE CORRECCIONES DEL USUARIO:\n${examples.map((e) => `"${e.raw_text}" → ${e.category}`).join('\n')}` : ''}

GASTO A CATEGORIZAR:
- Descripción: ${description}
- Comercio: ${merchant || 'desconocido'}
- Monto: $${amountArs} ARS

Responde SOLO con JSON:
{"category_id": <id>, "subcategory_id": <id o null>, "confidence": "high|medium|low", "reason": "breve explicación"}`;
  const result = await askClaude(prompt);
  const parsed = parseJSON(result);
  return (
    parsed || {
      category_id: null,
      subcategory_id: null,
      confidence: 'low',
      reason: 'No se pudo determinar',
    }
  );
}
export async function reviewTransaction(tx) {
  const categories = db
    .prepare('SELECT id, name, parent_id FROM categories ORDER BY parent_id NULLS FIRST, name')
    .all();
  const examples = db
    .prepare(
      'SELECT ce.raw_text, c.name as category FROM correction_examples ce JOIN categories c ON c.id = ce.corrected_category_id ORDER BY ce.created_at DESC LIMIT 10',
    )
    .all();
  const prompt = `Eres un asistente financiero. Revisá este gasto y detectá posibles problemas o mejoras en sus metadatos.

CATEGORÍAS DISPONIBLES:
${JSON.stringify(categories)}

${examples.length ? `CORRECCIONES PREVIAS DEL USUARIO:\n${examples.map((e) => `"${e.raw_text}" → ${e.category}`).join('\n')}` : ''}

GASTO A REVISAR:
${JSON.stringify(tx)}

Revisá y devolvé SOLO JSON con este esquema exacto:
{
  "ok": true|false,
  "issues": ["descripción de problema 1", ...],
  "suggestions": {
    "category_id": <id o null si está bien>,
    "date": "<YYYY-MM-DD o null si está bien>",
    "description": "<texto mejorado o null si está bien>",
    "merchant": "<comercio detectado o null si está bien>"
  },
  "confidence": "high|medium|low",
  "summary": "Frase corta explicando el estado general del gasto"
}

Si todo está bien, issues=[] y suggestions con todos null. Sé específico y útil.`;
  const result = await askClaude(prompt);
  const parsed = parseJSON(result);
  return (
    parsed || {
      ok: true,
      issues: [],
      suggestions: {},
      confidence: 'low',
      summary: 'No se pudo analizar',
    }
  );
}
