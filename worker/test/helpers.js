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
