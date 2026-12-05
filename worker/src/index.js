/**
 * Приймає заявки з форми «Запис на екскурсію», зберігає їх у D1 і пересилає в Telegram-групу
 * адміністрації з кнопками статусів; нагадує про неопрацьовані заявки, стежить за сайтом
 * і віддає дані для щотижневого звіту.
 *
 * Секрети (лише через `npx wrangler secret put`, ніколи не в коді й не в git):
 *   TELEGRAM_BOT_TOKEN      — токен бота @pinhvi_zayavky_bot
 *   TELEGRAM_CHAT_ID        — id групи «Заявки Пінгві»
 *   TELEGRAM_WEBHOOK_SECRET — секрет, з яким Telegram надсилає оновлення (scripts/set-webhook.sh)
 *   REPORT_TOKEN            — ключ щотижневого звіту (scripts/report/ у корені репозиторію)
 *   ALLOWED_USER_IDS        — Telegram id людей, яким відповідає AI-помічник (через кому)
 * Змінні (wrangler.toml): ALLOWED_ORIGIN — сайти (через кому), з яких браузер може надсилати форму;
 *   SITE_URL — сторінка, яку перевіряємо раз на 10 хвилин; BOT_USERNAME — ім'я бота для @згадок;
 *   AI_MODEL, AI_STT_MODEL — моделі Workers AI; AI_DAILY_NEURON_BUDGET — денний запас нейронів.
 * Прив'язки (wrangler.toml): FORM_LIMITER — обмеження частоти запитів з однієї IP-адреси; DB — база D1;
 *   AI — Workers AI (безкоштовний денний ліміт).
 *
 * Маршрути:
 *   POST /telegram/webhook          — натискання кнопок і звернення до помічника (лише із секретним заголовком)
 *   GET  /report/summary, POST /report/send, /report/gsc, /report/advice — для звіту (лише з REPORT_TOKEN)
 *   усе інше                        — форма заявки, як і раніше
 */

import { formatMessage, leadMessage, statusKeyboard } from './message.js';
import { tg } from './telegram.js';
import { createLead, attachMessage, dropLead, handleCallback, sendReminders, deleteOldPersonalData } from './crm.js';
import { checkSite, pruneSiteChecks } from './monitor.js';
import { handleReport, safeEqual } from './report.js';
import { handleMessage } from './bot.js';
import { sendMorningBrief } from './brief.js';

export { formatMessage };

const MAX_BODY_BYTES = 16 * 1024;
const MAX_WEBHOOK_BYTES = 64 * 1024;
const CLEANUP_CRON = '30 1 * * *';
const REPORT_PATHS = ['/report/summary', '/report/send', '/report/gsc', '/report/advice'];

const GROUPS = ['Молодша', 'Старша', 'Ще не знаю'];
const TIMES = ['Зранку', 'Вдень', 'Ввечері'];
const MAX_LEN = { parent: 100, phone: 40, child: 120, group: 20, time: 20, comment: 1000 };
const DEFAULT_ORIGINS = 'https://pinhvi.com.ua,https://www.pinhvi.com.ua,https://klishchyuriy.github.io';

/** Розбирає ALLOWED_ORIGIN («https://a, https://b») на список origin без зайвих пробілів і «/» у кінці. */
export function parseOrigins(value) {
  return String(value || DEFAULT_ORIGINS)
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === '/telegram/webhook') return handleWebhook(request, env, ctx);
    if (REPORT_PATHS.includes(pathname)) return handleReport(request, env, pathname);
    return handleForm(request, env);
  },

  async scheduled(event, env) {
    if (!env.DB) {
      console.error('config_error: немає прив’язки DB (D1) у wrangler.toml');
      return;
    }
    const now = Date.now();
    if (event.cron === CLEANUP_CRON) {
      await runSafe('pii_cleanup', () => deleteOldPersonalData(env, now));
      await runSafe('prune_site_checks', () => pruneSiteChecks(env, now));
      return;
    }
    await Promise.all([
      runSafe('reminders', () => sendReminders(env, now)),
      runSafe('site_check', () => checkSite(env, now)),
      runSafe('morning_brief', () => sendMorningBrief(env, now)),
    ]);
  },
};

async function runSafe(name, fn) {
  try {
    await fn();
  } catch (e) {
    console.error('scheduled_error', name, String(e));
  }
}

/* ---------- webhook Telegram ---------- */

async function handleWebhook(request, env, ctx) {
  if (request.method !== 'POST') return new Response('method not allowed', { status: 405 });
  const expected = String(env.TELEGRAM_WEBHOOK_SECRET || '').trim();
  const got = request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '';
  if (!expected || !(await safeEqual(got, expected))) {
    console.warn('webhook_forbidden');
    return new Response('forbidden', { status: 403 });
  }
  let update;
  try {
    const buf = await request.arrayBuffer();
    if (buf.byteLength > MAX_WEBHOOK_BYTES) return new Response('ok');
    update = JSON.parse(new TextDecoder().decode(buf));
  } catch {
    return new Response('ok');
  }
  // Завжди 200: інакше Telegram повторюватиме той самий update.
  if (update && update.message) {
    // Відповідь AI може тривати кілька секунд: Telegram отримує 200 одразу, відповідаємо у фоні.
    const work = handleMessage(env, update.message, Date.now())
      .catch((e) => console.error('bot_error', String((e && e.message) || e).slice(0, 160)));
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(work);
    else await work;
    return new Response('ok');
  }
  try {
    await handleCallback(env, update);
  } catch (e) {
    console.error('webhook_error', String(e));
  }
  return new Response('ok');
}

/* ---------- форма ---------- */

async function handleForm(request, env) {
  const allowedOrigins = parseOrigins(env.ALLOWED_ORIGIN);
  const origin = request.headers.get('Origin');
  const originOk = origin !== null && allowedOrigins.includes(origin);
  // Повертаємо саме той origin, з якого прийшов запит (CORS дозволяє лише одне значення).
  const cors = { 'Access-Control-Allow-Origin': originOk ? origin : allowedOrigins[0], Vary: 'Origin' };

  if (request.method === 'OPTIONS') {
    if (!originOk) return new Response(null, { status: 403, headers: { Vary: 'Origin' } });
    return new Response(null, {
      status: 204,
      headers: {
        ...cors,
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Accept',
        'Access-Control-Max-Age': '86400',
      },
    });
  }

  if (request.method !== 'POST') {
    return json({ ok: false, error: 'method_not_allowed' }, 405, { ...cors, Allow: 'POST, OPTIONS' });
  }

  // Браузер завжди надсилає Origin у крос-доменному POST; чужі сайти й «голі» запити відсіюємо.
  if (!originOk) return json({ ok: false, error: 'forbidden_origin' }, 403, cors);

  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  if (!(await allowRequest(env, ip))) {
    return json({ ok: false, error: 'too_many_requests' }, 429, { ...cors, 'Retry-After': '60' });
  }

  let data;
  try {
    data = await readBody(request);
  } catch (e) {
    const tooLarge = e && e.message === 'too_large';
    return json({ ok: false, error: tooLarge ? 'too_large' : 'bad_request' }, tooLarge ? 413 : 400, cors);
  }

  // Поле-пастка: людина його не бачить і не заповнює. Боту відповідаємо «успіхом», щоб не підказувати.
  if (data.website) return json({ ok: true }, 200, cors);

  const { fields, errors } = validate(data);
  if (errors.length) return json({ ok: false, error: 'invalid', fields: errors }, 400, cors);

  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
    console.error('config_error: TELEGRAM_BOT_TOKEN або TELEGRAM_CHAT_ID не задані (npx wrangler secret put …)');
    return json({ ok: false, error: 'not_configured' }, 500, cors);
  }

  // Спершу зберігаємо в D1 (щоб мати id для кнопок). Якщо база недоступна — заявка все одно піде в групу, без кнопок.
  const lead = await createLead(env, fields, Date.now());
  const sent = await sendToTelegram(env, lead ? leadMessage(lead) : formatMessage(fields),
    lead ? statusKeyboard(lead.id) : null);
  if (!sent) {
    if (lead) await dropLead(env, lead.id);
    return json({ ok: false, error: 'delivery_failed' }, 502, cors);
  }
  if (lead) await attachMessage(env, lead.id, sent.chat ? sent.chat.id : env.TELEGRAM_CHAT_ID, sent.message_id);

  return json({ ok: true }, 200, cors);
}

function json(body, status, headers) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}

/* ---------- обмеження частоти ---------- */

// Запасний лічильник у пам'яті ізолята — лише якщо прив'язка FORM_LIMITER недоступна.
const memoryHits = new Map();

async function allowRequest(env, ip) {
  if (env.FORM_LIMITER && typeof env.FORM_LIMITER.limit === 'function') {
    try {
      const { success } = await env.FORM_LIMITER.limit({ key: ip });
      return success;
    } catch (e) {
      console.error('rate_limiter_error', String(e));
    }
  }
  const now = Date.now();
  const windowMs = 60 * 1000;
  const recent = (memoryHits.get(ip) || []).filter((t) => now - t < windowMs);
  if (recent.length >= 3) {
    memoryHits.set(ip, recent);
    return false;
  }
  recent.push(now);
  memoryHits.set(ip, recent);
  if (memoryHits.size > 5000) memoryHits.clear();
  return true;
}

/* ---------- читання й перевірка ---------- */

async function readBody(request) {
  const declared = Number(request.headers.get('Content-Length') || 0);
  if (declared > MAX_BODY_BYTES) throw new Error('too_large');
  const buf = await request.arrayBuffer();
  if (buf.byteLength > MAX_BODY_BYTES) throw new Error('too_large');

  const rawType = request.headers.get('Content-Type') || '';
  const type = rawType.toLowerCase(); // лише для розпізнавання: boundary в multipart чутливий до регістру
  const out = {};
  if (type.includes('application/json')) {
    const obj = JSON.parse(new TextDecoder().decode(buf));
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('bad_json');
    for (const [k, v] of Object.entries(obj)) if (typeof v === 'string') out[k] = v;
    return out;
  }
  if (type.includes('multipart/form-data') || type.includes('application/x-www-form-urlencoded')) {
    const form = await new Response(buf, { headers: { 'Content-Type': rawType } }).formData();
    for (const [k, v] of form.entries()) if (typeof v === 'string' && !(k in out)) out[k] = v;
    return out;
  }
  throw new Error('unsupported_type');
}

function clean(value, max, multiline) {
  let s = String(value || '').normalize('NFC');
  // керівні символи геть (крім переносу рядка в коментарі)
  s = s.replace(multiline ? /[\u0000-\u0009\u000B-\u001F\u007F\u200B-\u200F\u2028-\u202E\u2066-\u2069]/g
                          : /[\u0000-\u001F\u007F\u200B-\u200F\u2028-\u202E\u2066-\u2069]/g, '');
  if (multiline) {
    s = s.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n');
  } else {
    s = s.replace(/\s+/g, ' ');
  }
  s = s.trim();
  return s.length > max ? null : s;
}

/** Повертає номер у форматі +380XXXXXXXXX (або інший міжнародний), чи null, якщо це не номер. */
export function normalizePhone(raw) {
  const s = String(raw || '').replace(/[\s().\- ]/g, '');
  if (!/^\+?\d+$/.test(s)) return null;
  const plus = s.startsWith('+');
  const d = s.replace(/^\+/, '');
  if (d.startsWith('380')) return d.length === 12 ? '+' + d : null;
  if (!plus && /^0\d{9}$/.test(d)) return '+38' + d;
  if (!plus && /^\d{9}$/.test(d)) return '+380' + d;
  if (plus && d.length >= 10 && d.length <= 15) return '+' + d;
  return null;
}

export function validate(data) {
  const errors = [];
  const fields = {};

  fields.parent = clean(data.parent, MAX_LEN.parent);
  if (!fields.parent || fields.parent.length < 2) errors.push('parent');

  const phone = clean(data.phone, MAX_LEN.phone);
  fields.phone = phone ? normalizePhone(phone) : null;
  if (!fields.phone) errors.push('phone');

  fields.child = clean(data.child, MAX_LEN.child);
  if (fields.child === null) errors.push('child');

  fields.group = clean(data.group, MAX_LEN.group);
  if (fields.group === null || (fields.group && !GROUPS.includes(fields.group))) errors.push('group');

  fields.time = clean(data.time, MAX_LEN.time);
  if (fields.time === null || (fields.time && !TIMES.includes(fields.time))) errors.push('time');

  fields.comment = clean(data.comment, MAX_LEN.comment, true);
  if (fields.comment === null) errors.push('comment');

  return { fields, errors };
}

/* ---------- Telegram ---------- */

/** Надсилає заявку в групу. Повертає надіслане повідомлення або null. */
async function sendToTelegram(env, text, keyboard) {
  const sent = await tg(env, 'sendMessage', {
    chat_id: env.TELEGRAM_CHAT_ID,
    text,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    ...(keyboard ? { reply_markup: keyboard } : {}),
  });
  if (!sent.ok) return null;

  // Без персональних даних: лише підтвердження доставки.
  const m = sent.result || {};
  console.log('telegram_sent', JSON.stringify({
    message_id: m.message_id,
    chat: m.chat && m.chat.title,
    buttons: Boolean(keyboard),
  }));
  return m;
}
