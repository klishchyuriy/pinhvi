import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { sendMorningBrief, buildBrief, nightStart, NOTHING_NEW_TEXT } from '../src/brief.js';
import { kyivToUtc } from '../src/kyiv-time.js';
import { makeEnv, mockFetch, CHAT_ID } from './helpers.js';

let fetchMock;
afterEach(() => fetchMock && fetchMock.restore());

const K = (y, m, d, h, min = 0) => kyivToUtc(y, m, d, h, min);
// 2026-12-04 — п'ятниця, 12-05 — субота, 12-07 — понеділок, 12-08 — вівторок.

function add(env, { at, parent = 'Тетяна Коваль', status = null, stage = 0, messageId = 101, chatId = CHAT_ID, statusAt = at + 3600000 }) {
  env.DB.sqlite.prepare(
    `INSERT INTO leads (created_at, parent, phone, group_name, chat_id, message_id, status, status_at, max_stage)
     VALUES (?, ?, '+380931110010', 'Молодша', ?, ?, ?, ?, ?)`,
  ).run(at, parent, chatId, messageId, status, status ? statusAt : null, stage);
}

const briefs = () => fetchMock.calls.filter((c) => c.method === 'sendMessage');

test('«ніч» — з 19:00 попереднього робочого дня (у понеділок — з п’ятниці)', () => {
  assert.equal(nightStart(K(2026, 12, 8, 8)), K(2026, 12, 7, 19));
  assert.equal(nightStart(K(2026, 12, 7, 8)), K(2026, 12, 4, 19));
});

test('понеділковий бриф: нічні заявки з вихідних, кому передзвонити з посиланнями, екскурсії, минулий тиждень', async () => {
  fetchMock = mockFetch();
  const env = makeEnv();
  add(env, { at: K(2026, 12, 4, 18), parent: 'Тетяна <Коваль>', messageId: 201 }); // п'ятниця, до 19:00 — не «ніч», але чекає
  add(env, { at: K(2026, 12, 5, 10), parent: 'Роман Гнатюк', messageId: 202 }); // субота, чекає
  add(env, { at: K(2026, 12, 6, 20), parent: 'Юлія Кравець', status: 'called', stage: 1, messageId: 203 }); // неділя
  add(env, { at: K(2026, 11, 25, 12), parent: 'Андрій Бондар', status: 'excursion', stage: 2, messageId: 204 });
  add(env, { at: K(2026, 10, 1, 12), parent: 'Давня екскурсія', status: 'excursion', stage: 2, messageId: 205 }); // понад 14 днів

  assert.equal(await sendMorningBrief(env, K(2026, 12, 7, 8, 0)), true);
  const [msg] = briefs();
  assert.equal(msg.payload.chat_id, CHAT_ID);
  assert.equal(msg.payload.parse_mode, 'HTML');
  assert.equal(msg.payload.text, [
    '☀️ <b>Доброго ранку!</b>',
    '',
    '🆕 Нових заявок за ніч: 2',
    '',
    '📞 <b>Кому передзвонити (2):</b>',
    '• <a href="https://t.me/c/1234567890/201">Тетяна &lt;Коваль&gt;</a> — 4 грудня о 18:00',
    '• <a href="https://t.me/c/1234567890/202">Роман Гнатюк</a> — 5 грудня о 10:00',
    '',
    '📅 Призначені екскурсії: 1',
    '',
    '📊 Минулий тиждень: заявок 3 → зателефонували 1 → екскурсій 0 → записались 0',
  ].join('\n'));
  assert.doesNotMatch(msg.payload.text, /\+380/);
});

test('нічого нового — коротке побажання', async () => {
  fetchMock = mockFetch();
  const env = makeEnv();
  add(env, { at: K(2026, 12, 1, 12), status: 'enrolled', stage: 3 });
  assert.equal(await buildBrief(env, K(2026, 12, 8, 8)), NOTHING_NEW_TEXT);
  assert.equal(NOTHING_NEW_TEXT, 'Доброго ранку! Нових заявок немає, гарного дня 🐧');
});

test('посередині тижня — «Цей тиждень»; без посилань у звичайній групі; довгий список скорочується', async () => {
  fetchMock = mockFetch();
  const env = makeEnv();
  for (let i = 0; i < 12; i++) add(env, { at: K(2026, 12, 7, 9, i), parent: `Батьки ${i}`, chatId: '-4001', messageId: 300 + i });
  const text = await buildBrief(env, K(2026, 12, 9, 8, 0));
  assert.match(text, /🆕 За ніч нових заявок немає/);
  assert.match(text, /Кому передзвонити \(12\)/);
  assert.match(text, /• Батьки 0 — 7 грудня о 9:00/);
  assert.doesNotMatch(text, /t\.me/);
  assert.match(text, /…і ще 2/);
  assert.match(text, /📊 Цей тиждень: заявок 12 → зателефонували 0/);
  assert.doesNotMatch(text, /Призначені екскурсії/);
});

test('лише робочі дні о 8:00 за Києвом, один раз; невдача — повтор за 10 хвилин', async () => {
  let fail = true;
  fetchMock = mockFetch({ telegramReply: () => (fail ? Response.json({ ok: false }, { status: 500 }) : null) });
  const env = makeEnv();
  add(env, { at: K(2026, 12, 7, 7) });

  assert.equal(await sendMorningBrief(env, K(2026, 12, 7, 7, 50)), false);
  assert.equal(await sendMorningBrief(env, K(2026, 12, 5, 8, 0)), false); // субота
  assert.equal(await sendMorningBrief(env, K(2026, 12, 6, 8, 0)), false); // неділя
  assert.equal(briefs().length, 0);

  assert.equal(await sendMorningBrief(env, K(2026, 12, 7, 8, 0)), false); // Telegram не прийняв
  fail = false;
  assert.equal(await sendMorningBrief(env, K(2026, 12, 7, 8, 10)), true);
  assert.equal(await sendMorningBrief(env, K(2026, 12, 7, 8, 20)), false);
  assert.equal(await sendMorningBrief(env, K(2026, 12, 7, 9, 0)), false);
  assert.equal(briefs().length, 2);
  assert.equal(await sendMorningBrief(env, K(2026, 12, 8, 8, 0)), true); // наступного дня — знову
});

test('літній час: 8:00 за Києвом — це 5:00 UTC', async () => {
  fetchMock = mockFetch();
  const env = makeEnv();
  const summer8 = Date.parse('2026-07-01T05:00:00Z'); // середа
  assert.equal(await sendMorningBrief(env, summer8 - 60000), false);
  assert.equal(await sendMorningBrief(env, summer8), true);
  assert.equal(briefs()[0].payload.text, NOTHING_NEW_TEXT);
});

test('бриф іде з cron «*/10» разом із нагадуваннями й перевіркою сайту', async () => {
  fetchMock = mockFetch({ siteReply: () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } }) });
  const env = makeEnv();
  const realNow = Date.now;
  Date.now = () => K(2026, 12, 8, 8, 0);
  try {
    await worker.scheduled({ cron: '*/10 * * * *' }, env);
  } finally {
    Date.now = realNow;
  }
  assert.equal(briefs().length, 1);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM site_checks').get().n, 1);
});
