/**
 * Приймає заявки з форми «Запис на екскурсію» і пересилає їх у Telegram-групу адміністрації.
 *
 * Секрети (лише через `npx wrangler secret put`, ніколи не в коді й не в git):
 *   TELEGRAM_BOT_TOKEN — токен бота @pinhvi_zayavky_bot
 *   TELEGRAM_CHAT_ID   — id групи «Заявки Пінгві»
 * Змінні (wrangler.toml): ALLOWED_ORIGIN — сайти (через кому), з яких браузер може надсилати форму.
 * Прив'язка FORM_LIMITER (wrangler.toml) — обмеження частоти запитів з однієї IP-адреси.
 */

const MAX_BODY_BYTES = 16 * 1024;
const TELEGRAM_TIMEOUT_MS = 10000;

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
  async fetch(request, env) {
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

    const sent = await sendToTelegram(env, formatMessage(fields));
    if (!sent) return json({ ok: false, error: 'delivery_failed' }, 502, cors);

    return json({ ok: true }, 200, cors);
  },
};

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

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function formatMessage(f) {
  const or = (v) => (v ? esc(v) : '—');
  return [
    '🐧 <b>Нова заявка на екскурсію</b>',
    '',
    `<b>Ім’я:</b> ${esc(f.parent)}`,
    `<b>Телефон:</b> ${esc(f.phone)}`,
    `<b>Дитина:</b> ${or(f.child)}`,
    `<b>Група:</b> ${or(f.group)}`,
    `<b>Зручний час:</b> ${or(f.time)}`,
    `<b>Коментар:</b> ${or(f.comment)}`,
  ].join('\n');
}

async function sendToTelegram(env, text) {
  const url = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`;
  let res, body;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: env.TELEGRAM_CHAT_ID,
        text,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
      }),
      signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS),
    });
    body = await res.json().catch(() => null);
  } catch (e) {
    console.error('telegram_network_error', String(e && e.name === 'TimeoutError' ? 'timeout' : e));
    return false;
  }

  if (!res.ok || !body || !body.ok) {
    const migrate = body && body.parameters && body.parameters.migrate_to_chat_id;
    console.error('telegram_error', res.status, body && body.description,
      migrate ? `група стала супергрупою, новий chat_id: ${migrate}` : '');
    return false;
  }

  // Без персональних даних: лише підтвердження доставки.
  const m = body.result || {};
  console.log('telegram_sent', JSON.stringify({
    message_id: m.message_id,
    chat: m.chat && m.chat.title,
    entities: (m.entities || []).map((e) => e.type),
  }));
  return true;
}
