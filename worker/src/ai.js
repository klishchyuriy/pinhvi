/**
 * Перехідник до моделі Workers AI (прив'язка AI у wrangler.toml).
 * Модель задає змінна AI_MODEL у wrangler.toml: щоб перейти на іншу, достатньо змінити її.
 * Розуміє обидва формати відповідей Workers AI: OpenAI-сумісний (choices[0].message.tool_calls)
 * і «традиційний» (response + tool_calls).
 */

export const DEFAULT_MODEL = '@cf/google/gemma-4-26b-a4b-it';
export const DEFAULT_STT_MODEL = '@cf/openai/whisper-large-v3-turbo';

/**
 * Ціни в нейронах за мільйон токенів [вхід, вихід] (developers.cloudflare.com/workers-ai/platform/pricing/).
 * Потрібні лише для оцінки денної витрати; невідома модель рахується за найдорожчою ціною.
 */
export const NEURON_RATES = {
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast': [26668, 204805],
  '@cf/meta/llama-4-scout-17b-16e-instruct': [24545, 77273],
  '@cf/mistralai/mistral-small-3.1-24b-instruct': [31876, 50488],
  '@cf/qwen/qwen3-30b-a3b-fp8': [4625, 30475],
  '@cf/openai/gpt-oss-120b': [31818, 68182],
  '@cf/openai/gpt-oss-20b': [18182, 27273],
  '@cf/google/gemma-3-12b-it': [31371, 50560],
  '@cf/google/gemma-4-26b-a4b-it': [9091, 27273],
  '@cf/zai-org/glm-4.7-flash': [5500, 36400],
  '@cf/ibm-granite/granite-4.0-h-micro': [1542, 10158],
};
const FALLBACK_RATE = [31876, 204805];

/**
 * Додаткові параметри для окремих моделей. Моделі з «роздумами» (Gemma 4, GLM, Qwen 3) інакше
 * витрачають увесь ліміт відповіді на міркування англійською і повертають порожній текст.
 */
const NO_THINKING = { chat_template_kwargs: { enable_thinking: false } };
export const MODEL_OPTIONS = {
  '@cf/google/gemma-4-26b-a4b-it': NO_THINKING,
  '@cf/zai-org/glm-4.7-flash': NO_THINKING,
  '@cf/qwen/qwen3-30b-a3b-fp8': NO_THINKING,
};
export const STT_NEURONS_PER_MINUTE = 46.63;

/** Денний безкоштовний ліміт вичерпано (або наш власний запас на день). */
export class AiLimitError extends Error {
  constructor() {
    super('ai_daily_limit');
  }
}

export function isLimitError(e) {
  return /\b4006\b|daily free allocation|neurons/i.test(String(e && (e.message || e)));
}

/** Нейрони за виклик: Workers AI часто сам повертає usage.neurons, інакше рахуємо за цінами вище. */
export function estimateNeurons(model, usage) {
  if (typeof usage.neurons === 'number') return usage.neurons;
  const [inRate, outRate] = NEURON_RATES[model] || FALLBACK_RATE;
  return ((usage.prompt_tokens || 0) * inRate + (usage.completion_tokens || 0) * outRate) / 1e6;
}

function parseArgs(v) {
  if (v && typeof v === 'object') return v;
  try {
    const o = JSON.parse(v || '{}');
    return o && typeof o === 'object' ? o : {};
  } catch {
    return {};
  }
}

/** Приводить відповідь будь-якого формату до { text, toolCalls, usage, raw }. */
export function normalize(res) {
  if (res && Array.isArray(res.choices)) {
    const msg = (res.choices[0] && res.choices[0].message) || {};
    return {
      format: 'openai',
      text: typeof msg.content === 'string' ? msg.content : '',
      toolCalls: (msg.tool_calls || []).map((tc, i) => ({
        id: tc.id || `call_${i}`,
        name: (tc.function && tc.function.name) || tc.name,
        args: parseArgs(tc.function ? tc.function.arguments : tc.arguments),
      })),
      usage: res.usage || {},
    };
  }
  const r = res || {};
  return {
    format: 'legacy',
    text: typeof r.response === 'string' ? r.response : (r.response ? JSON.stringify(r.response) : ''),
    toolCalls: (r.tool_calls || []).map((tc, i) => ({
      id: tc.id || `call_${i}`,
      name: tc.name || (tc.function && tc.function.name),
      args: parseArgs(tc.arguments !== undefined ? tc.arguments : tc.function && tc.function.arguments),
    })),
    usage: r.usage || {},
  };
}

/** Один виклик моделі. Повертає нормалізовану відповідь; при вичерпаному ліміті кидає AiLimitError. */
export async function chat(env, model, { messages, tools, maxTokens = 400 }) {
  let res;
  try {
    res = await env.AI.run(model, {
      messages,
      ...(tools && tools.length ? { tools } : {}),
      max_tokens: maxTokens,
      temperature: 0.2,
      ...(MODEL_OPTIONS[model] || {}),
    });
  } catch (e) {
    if (isLimitError(e)) throw new AiLimitError();
    throw e;
  }
  return normalize(res);
}

/** Повідомлення, які треба додати в розмову після виклику функцій (у форматі, яким відповіла модель). */
export function toolFollowUp(reply, results) {
  if (reply.format === 'openai') {
    return [
      {
        role: 'assistant',
        content: reply.text || '',
        tool_calls: reply.toolCalls.map((tc) => ({
          id: tc.id, type: 'function', function: { name: tc.name, arguments: JSON.stringify(tc.args) },
        })),
      },
      ...reply.toolCalls.map((tc, i) => ({
        role: 'tool', tool_call_id: tc.id, name: tc.name, content: JSON.stringify(results[i]),
      })),
    ];
  }
  return [
    { role: 'assistant', content: JSON.stringify(reply.toolCalls.map((tc) => ({ name: tc.name, arguments: tc.args }))) },
    ...reply.toolCalls.map((tc, i) => ({
      role: 'tool', tool_call_id: tc.id, name: tc.name, content: JSON.stringify(results[i]),
    })),
  ];
}

/** Розпізнає голосове (байти OGG/Opus з Telegram). Повертає текст. */
export async function transcribe(env, model, bytes) {
  let res;
  try {
    res = await env.AI.run(model, { audio: toBase64(bytes), language: 'uk', task: 'transcribe' });
  } catch (e) {
    if (isLimitError(e)) throw new AiLimitError();
    throw e;
  }
  return String((res && res.text) || '').trim();
}

function toBase64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (typeof u8.toBase64 === 'function') return u8.toBase64();
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
