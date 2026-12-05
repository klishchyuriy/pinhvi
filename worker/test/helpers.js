// Тестове оточення Worker: D1 на node:sqlite у пам'яті й підмінений fetch (Telegram і сайт).
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';

const MIGRATIONS = new URL('../migrations/', import.meta.url);

/** Мінімальна імітація D1: prepare().bind().first()/all()/run() і batch(). */
export function makeD1() {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(f, MIGRATIONS), 'utf8'));
  }
  const statement = (sql, params = []) => ({
    bind: (...p) => statement(sql, p),
    first: async () => db.prepare(sql).all(...params)[0] ?? null,
    all: async () => ({ results: db.prepare(sql).all(...params) }),
    run: async () => {
      const r = db.prepare(sql).run(...params);
      return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    },
    exec: () => db.prepare(sql).run(...params),
  });
  return {
    sqlite: db,
    prepare: (sql) => statement(sql),
    batch: async (stmts) => {
      db.exec('BEGIN');
      try {
        for (const s of stmts) s.exec();
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

export const CHAT_ID = '-1001234567890';

export function makeEnv(overrides = {}) {
  return {
    TELEGRAM_BOT_TOKEN: '123:test',
    TELEGRAM_CHAT_ID: CHAT_ID,
    TELEGRAM_WEBHOOK_SECRET: 'webhook-secret',
    REPORT_TOKEN: 'report-token',
    ALLOWED_ORIGIN: 'https://pinhvi.com.ua',
    SITE_URL: 'https://pinhvi.com.ua/',
    FORM_LIMITER: { limit: async () => ({ success: true }) },
    DB: makeD1(),
    ...overrides,
  };
}

/**
 * Підміняє глобальний fetch. Запити до Telegram записуються в calls і отримують «успіх»
 * (або відповідь із telegramReply(method, payload)); інші — siteReply(url).
 */
export function mockFetch({ telegramReply, siteReply } = {}) {
  const calls = [];
  let nextMessageId = 100;
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const tgMatch = /^https:\/\/api\.telegram\.org\/bot[^/]+\/(\w+)$/.exec(url);
    if (tgMatch) {
      const method = tgMatch[1];
      const payload = JSON.parse(init.body);
      calls.push({ method, payload });
      const custom = telegramReply && telegramReply(method, payload);
      if (custom) return custom;
      const result = method === 'sendMessage'
        ? { message_id: ++nextMessageId, chat: { id: Number(payload.chat_id), title: 'Заявки Пінгві' } }
        : true;
      return Response.json({ ok: true, result });
    }
    if (siteReply) return siteReply(url);
    throw new Error(`unexpected fetch ${url}`);
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

export function formRequest(fields, { origin = 'https://pinhvi.com.ua' } = {}) {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.append(k, v);
  return new Request('https://pinhvi-zayavky.example.workers.dev/', { method: 'POST', headers: { Origin: origin }, body });
}

export function webhookRequest(update, secret = 'webhook-secret') {
  return new Request('https://pinhvi-zayavky.example.workers.dev/telegram/webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(secret ? { 'X-Telegram-Bot-Api-Secret-Token': secret } : {}) },
    body: JSON.stringify(update),
  });
}

export function callbackUpdate({ leadId, status, messageId, chatId = CHAT_ID, from = { id: 7, first_name: 'Олена', last_name: 'Петрівна' } }) {
  return {
    update_id: 1,
    callback_query: {
      id: 'cb1',
      from,
      data: `st:${leadId}:${status}`,
      message: { message_id: messageId, chat: { id: Number(chatId), type: 'supergroup' } },
    },
  };
}

/* ---------- AI-помічник ---------- */

export const BOT_ID = 123; // з токена '123:test'
export const ALLOWED = 7;

/**
 * Імітація прив'язки AI. replies — масив відповідей (по одній на виклик) або функцій (model, input) => відповідь;
 * Error у масиві — виклик кидає цю помилку. Усі виклики — у calls.
 */
export function makeAI(replies = []) {
  const calls = [];
  const queue = [...replies];
  return {
    calls,
    run: async (model, input) => {
      calls.push({ model, input });
      const next = queue.length ? queue.shift() : openai('Готово.');
      if (next instanceof Error) throw next;
      return typeof next === 'function' ? next(model, input) : next;
    },
  };
}

/** Відповідь моделі у форматі OpenAI: текст або виклики функцій [{ name, args }]. */
export function openai(text, toolCalls = [], usage = { prompt_tokens: 1000, completion_tokens: 50, neurons: 10 }) {
  return {
    choices: [{
      message: {
        role: 'assistant',
        content: text,
        tool_calls: toolCalls.map((t, i) => ({
          id: `call_${i}`, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.args || {}) },
        })),
      },
    }],
    usage,
  };
}

export function messageUpdate({
  text, chatId = CHAT_ID, chatType = 'supergroup', from = { id: ALLOWED, first_name: 'Олена' },
  entities, replyTo, voice, messageId = 500,
} = {}) {
  const message = { message_id: messageId, from, chat: { id: Number(chatId), type: chatType }, date: 1 };
  if (text !== undefined) message.text = text;
  if (entities) message.entities = entities;
  if (replyTo) message.reply_to_message = replyTo;
  if (voice) message.voice = voice;
  return { update_id: 2, message };
}

/** Сутності для тексту: @згадки й команда на початку (зсуви — у UTF-16, як у Telegram). */
export function entitiesFor(text) {
  const out = [];
  const cmd = /^\/\w+(@\w+)?/.exec(text);
  if (cmd) out.push({ type: 'bot_command', offset: 0, length: cmd[0].length });
  for (const m of text.matchAll(/@\w+/g)) {
    if (cmd && m.index < cmd[0].length) continue;
    out.push({ type: 'mention', offset: m.index, length: m[0].length });
  }
  return out;
}
