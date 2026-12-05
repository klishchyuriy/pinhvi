import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { sendReminders, deleteOldPersonalData } from '../src/crm.js';
import { checkSite, SITE_DOWN_TEXT } from '../src/monitor.js';
import {
  makeEnv, mockFetch, formRequest, webhookRequest, callbackUpdate, CHAT_ID,
} from './helpers.js';

const FIELDS = {
  parent: 'Олена', phone: '067 123 45 67', child: 'Марійка, 2 роки', group: 'Молодша', time: 'Зранку', comment: 'Привіт <b>',
};

let fetchMock;
afterEach(() => fetchMock && fetchMock.restore());

async function submit(env, fields = FIELDS, opts) {
  const res = await worker.fetch(formRequest(fields, opts), env);
  return { status: res.status, body: await res.json() };
}

const lead = (env, id = 1) => env.DB.sqlite.prepare('SELECT * FROM leads WHERE id = ?').get(id);

/* ---------- форма ---------- */

test('заявка зберігається в D1 і йде в групу з кнопками', async () => {
  fetchMock = mockFetch();
  const env = makeEnv();
  const { status, body } = await submit(env);
  assert.equal(status, 200);
  assert.deepEqual(body, { ok: true });

  const [send] = fetchMock.calls;
  assert.equal(send.method, 'sendMessage');
  assert.equal(send.payload.chat_id, CHAT_ID);
  assert.equal(send.payload.parse_mode, 'HTML');
  assert.match(send.payload.text, /Нова заявка на екскурсію/);
  assert.match(send.payload.text, /\+380671234567/);
  assert.match(send.payload.text, /Привіт &lt;b&gt;/);
  assert.match(send.payload.text, /Статус:<\/b> 🆕 Нова, чекає дзвінка/);
  const buttons = send.payload.reply_markup.inline_keyboard.flat();
  assert.deepEqual(buttons.map((b) => b.text),
    ['📞 Подзвонили', '📅 Екскурсія', '✅ Записались', '❌ Відмова']);
  assert.deepEqual(buttons.map((b) => b.callback_data), ['st:1:called', 'st:1:excursion', 'st:1:enrolled', 'st:1:refused']);

  const row = lead(env);
  assert.equal(row.phone, '+380671234567');
  assert.equal(row.group_name, 'Молодша');
  assert.equal(row.chat_id, CHAT_ID);
  assert.equal(row.message_id, 101);
  assert.equal(row.status, null);
  assert.ok(row.remind_due_at > row.created_at);
});

test('база недоступна — заявка все одно приходить у групу (без кнопок)', async () => {
  fetchMock = mockFetch();
  const env = makeEnv();
  env.DB.prepare = () => { throw new Error('D1 down'); };
  const { status } = await submit(env);
  assert.equal(status, 200);
  assert.equal(fetchMock.calls[0].payload.reply_markup, undefined);
  assert.match(fetchMock.calls[0].payload.text, /Нова заявка на екскурсію/);
});

test('Telegram недоступний — 502, заявка не лишається в базі', async () => {
  fetchMock = mockFetch({ telegramReply: () => Response.json({ ok: false, description: 'Bad Request' }, { status: 400 }) });
  const env = makeEnv();
  const { status, body } = await submit(env);
  assert.equal(status, 502);
  assert.equal(body.error, 'delivery_failed');
  assert.equal(lead(env), undefined);
});

test('honeypot, чужий сайт і rate limit працюють як раніше', async () => {
  fetchMock = mockFetch();
  const env = makeEnv();
  assert.deepEqual((await submit(env, { ...FIELDS, website: 'spam' })).body, { ok: true });
  assert.equal((await submit(env, FIELDS, { origin: 'https://evil.example' })).status, 403);
  env.FORM_LIMITER = { limit: async () => ({ success: false }) };
  assert.equal((await submit(env)).status, 429);
  assert.equal(fetchMock.calls.length, 0);
  assert.equal(lead(env), undefined);
});

/* ---------- кнопки ---------- */

async function press(env, update, secret) {
  const res = await worker.fetch(webhookRequest(update, secret), env);
  return res.status;
}

test('webhook без секрету або з неправильним секретом — 403', async () => {
  fetchMock = mockFetch();
  const env = makeEnv();
  await submit(env);
  assert.equal(await press(env, callbackUpdate({ leadId: 1, status: 'called', messageId: 101 }), null), 403);
  assert.equal(await press(env, callbackUpdate({ leadId: 1, status: 'called', messageId: 101 }), 'wrong'), 403);
  assert.equal(lead(env).status, null);
  assert.equal(fetchMock.calls.length, 1);
});

test('натискання кнопки змінює статус і оновлює повідомлення', async () => {
  fetchMock = mockFetch();
  const env = makeEnv();
  await submit(env);
  assert.equal(await press(env, callbackUpdate({ leadId: 1, status: 'excursion', messageId: 101 })), 200);

  const row = lead(env);
  assert.equal(row.status, 'excursion');
  assert.equal(row.status_by, 'Олена Петрівна');
  assert.equal(row.max_stage, 2);

  const edit = fetchMock.calls.find((c) => c.method === 'editMessageText');
  assert.equal(edit.payload.message_id, 101);
  assert.match(edit.payload.text, /Статус:<\/b> 📅 Екскурсія призначена/);
  assert.match(edit.payload.text, /Олена Петрівна · \d+ \S+ о \d+:\d\d/);
  assert.match(edit.payload.text, /\+380671234567/);
  assert.deepEqual(edit.payload.reply_markup.inline_keyboard.flat().map((b) => b.text),
    ['📞 Подзвонили', '📅 Екскурсія', '✅ Записались', '❌ Відмова']);
  const ack = fetchMock.calls.find((c) => c.method === 'answerCallbackQuery');
  assert.equal(ack.payload.text, 'Готово: 📅 Екскурсія призначена');

  // Статус можна змінити пізніше; попередній іде в «Раніше», max_stage не зменшується.
  await press(env, callbackUpdate({ leadId: 1, status: 'refused', messageId: 101, from: { id: 8, first_name: 'Ірина' } }));
  assert.equal(lead(env).status, 'refused');
  assert.equal(lead(env).max_stage, 2);
  const edits = fetchMock.calls.filter((c) => c.method === 'editMessageText');
  assert.match(edits[1].payload.text, /Статус:<\/b> ❌ Відмова\n<i>Ірина/);
  assert.match(edits[1].payload.text, /Раніше:\n• 📅 Екскурсія призначена — Олена Петрівна/);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM lead_events').get().n, 2);
});

test('той самий статус повторно — без зайвого редагування', async () => {
  fetchMock = mockFetch();
  const env = makeEnv();
  await submit(env);
  await press(env, callbackUpdate({ leadId: 1, status: 'called', messageId: 101 }));
  await press(env, callbackUpdate({ leadId: 1, status: 'called', messageId: 101 }));
  assert.equal(fetchMock.calls.filter((c) => c.method === 'editMessageText').length, 1);
  assert.equal(fetchMock.calls.at(-1).payload.text, 'Статус уже такий: 📞 Зателефонували');
});

test('база не зберегла статус — людина бачить прохання спробувати ще раз', async () => {
  fetchMock = mockFetch();
  const env = makeEnv();
  await submit(env);
  env.DB.batch = async () => { throw new Error('D1 down'); };
  assert.equal(await press(env, callbackUpdate({ leadId: 1, status: 'called', messageId: 101 })), 200);
  assert.equal(lead(env).status, null);
  assert.equal(fetchMock.calls.at(-1).payload.text, 'Не вдалося зберегти статус. Спробуйте ще раз за хвилину.');
  assert.equal(fetchMock.calls.filter((c) => c.method === 'editMessageText').length, 0);
});

test('кнопки працюють лише в нашій групі й лише під своєю заявкою', async () => {
  fetchMock = mockFetch();
  const env = makeEnv();
  await submit(env);
  await press(env, callbackUpdate({ leadId: 1, status: 'called', messageId: 101, chatId: '-100999' }));
  assert.equal(lead(env).status, null);
  assert.equal(fetchMock.calls.at(-1).payload.text, 'Ці кнопки працюють лише в групі «Заявки Пінгві».');

  await press(env, callbackUpdate({ leadId: 1, status: 'called', messageId: 555 }));
  assert.equal(lead(env).status, null);
  await press(env, callbackUpdate({ leadId: 42, status: 'called', messageId: 101 }));
  assert.equal(fetchMock.calls.at(-1).payload.text, 'Цю заявку не знайдено.');
  assert.equal(fetchMock.calls.filter((c) => c.method === 'editMessageText').length, 0);
});

/* ---------- нагадування ---------- */

test('нагадування — один раз, відповіддю на заявку, без персональних даних', async () => {
  fetchMock = mockFetch();
  const env = makeEnv();
  await submit(env);
  await submit(env, { ...FIELDS, phone: '0501112233' });
  await press(env, callbackUpdate({ leadId: 2, status: 'called', messageId: 102 }));

  const dueAt = lead(env, 1).remind_due_at;
  await sendReminders(env, dueAt - 1000);
  assert.equal(fetchMock.calls.filter((c) => c.payload.reply_parameters).length, 0);

  await sendReminders(env, dueAt + 1000);
  await sendReminders(env, dueAt + 2000);
  const reminders = fetchMock.calls.filter((c) => c.payload.reply_parameters);
  assert.equal(reminders.length, 1);
  assert.equal(reminders[0].payload.reply_parameters.message_id, 101);
  assert.match(reminders[0].payload.text, /^⏰ Нагадування/);
  assert.doesNotMatch(reminders[0].payload.text, /Олена|\+380/);
  assert.match(reminders[0].payload.text, /«📞 Подзвонили»/);
  assert.ok(lead(env, 1).reminded_at);
  assert.equal(lead(env, 2).reminded_at, null);
});

test('нагадування повторюється, якщо Telegram його не прийняв', async () => {
  let fail = false;
  fetchMock = mockFetch({
    telegramReply: (method, p) => (fail && p.reply_parameters ? Response.json({ ok: false }, { status: 500 }) : null),
  });
  const env = makeEnv();
  await submit(env);
  fail = true;
  await sendReminders(env, lead(env).remind_due_at);
  assert.equal(lead(env).reminded_at, null);
  fail = false;
  await sendReminders(env, lead(env).remind_due_at + 600000);
  assert.ok(lead(env).reminded_at);
});

/* ---------- 12 місяців ---------- */

test('через 12 місяців контакти видаляються з бази й зі старого повідомлення', async () => {
  fetchMock = mockFetch();
  const env = makeEnv();
  await submit(env);
  await press(env, callbackUpdate({ leadId: 1, status: 'enrolled', messageId: 101 }));
  await submit(env);
  const created = lead(env).created_at;

  assert.equal(await deleteOldPersonalData(env, created + 360 * 86400000), 0);

  env.DB.sqlite.prepare('UPDATE leads SET created_at = ? WHERE id = 2').run(created + 10 * 86400000);
  assert.equal(await deleteOldPersonalData(env, created + 366 * 86400000), 1);
  const row = lead(env);
  assert.equal(row.parent, null);
  assert.equal(row.phone, null);
  assert.equal(row.child, null);
  assert.equal(row.comment, null);
  assert.equal(row.status, 'enrolled');
  assert.equal(row.group_name, 'Молодша');
  assert.equal(lead(env, 2).phone, '+380671234567');

  const edit = fetchMock.calls.filter((c) => c.method === 'editMessageText').at(-1);
  assert.equal(edit.payload.message_id, 101);
  assert.equal(edit.payload.reply_markup, undefined);
  assert.match(edit.payload.text, /Контакти видалено автоматично/);
  assert.doesNotMatch(edit.payload.text, /380|Олена<|Марійка/);
  assert.match(edit.payload.text, /✅ Записались/);
});

/* ---------- сайт ---------- */

const probe = (ok) => async () => ({ ok, status: ok ? 200 : 503, ms: 50, error: ok ? null : 'http_503' });

test('сайт не відкривається 2 перевірки поспіль — одне попередження, потім «знову працює»', async () => {
  fetchMock = mockFetch();
  const env = makeEnv();
  const t0 = Date.parse('2026-12-07T08:00:00Z');
  const step = 10 * 60000;

  await checkSite(env, t0, probe(true));
  await checkSite(env, t0 + step, probe(false));
  assert.equal(fetchMock.calls.length, 0, 'одна невдала перевірка — ще не тривога');

  await checkSite(env, t0 + 2 * step, probe(false));
  await checkSite(env, t0 + 3 * step, probe(false));
  const texts = fetchMock.calls.map((c) => c.payload.text);
  assert.deepEqual(texts, [SITE_DOWN_TEXT]);

  await checkSite(env, t0 + 4 * step, probe(true));
  assert.equal(fetchMock.calls.length, 2);
  assert.equal(fetchMock.calls[1].payload.text, '✅ Сайт знову працює\nНе відкривався приблизно 30 хв.');

  await checkSite(env, t0 + 5 * step, probe(true));
  assert.equal(fetchMock.calls.length, 2);
});

test('попередження про збій повторюється, якщо Telegram його не прийняв', async () => {
  let fail = true;
  fetchMock = mockFetch({ telegramReply: () => (fail ? Response.json({ ok: false }, { status: 500 }) : null) });
  const env = makeEnv();
  const t0 = Date.parse('2026-12-07T08:00:00Z');
  await checkSite(env, t0, probe(false));
  await checkSite(env, t0 + 600000, probe(false));
  fail = false;
  await checkSite(env, t0 + 1200000, probe(false));
  assert.equal(fetchMock.calls.filter((c) => c.payload.text === SITE_DOWN_TEXT).length, 2);
  await checkSite(env, t0 + 1800000, probe(false));
  assert.equal(fetchMock.calls.filter((c) => c.payload.text === SITE_DOWN_TEXT).length, 2);
});

test('справжня перевірка сайту: 200 і HTML — працює, 500 чи таймаут — ні', async () => {
  const env = makeEnv();
  fetchMock = mockFetch({ siteReply: () => new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } }) });
  assert.equal((await checkSite(env, Date.now())).ok, true);
  fetchMock.restore();
  fetchMock = mockFetch({ siteReply: () => new Response('oops', { status: 500 }) });
  assert.equal((await checkSite(env, Date.now() + 1)).ok, false);
  fetchMock.restore();
  fetchMock = mockFetch({ siteReply: () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e; } });
  const r = await checkSite(env, Date.now() + 2);
  assert.equal(r.error, 'timeout');
});

/* ---------- звіт ---------- */

function reportRequest(path, { token = 'report-token', method = 'GET', body } = {}) {
  return new Request(`https://w.example${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
}

test('звіт: без ключа — 401', async () => {
  fetchMock = mockFetch();
  const env = makeEnv();
  assert.equal((await worker.fetch(reportRequest('/report/summary?from=0&to=1', { token: null }), env)).status, 401);
  assert.equal((await worker.fetch(reportRequest('/report/summary?from=0&to=1', { token: 'nope' }), env)).status, 401);
  assert.equal((await worker.fetch(reportRequest('/report/send', { token: 'nope', method: 'POST', body: { text: 'x' } }), env)).status, 401);
  assert.equal((await worker.fetch(reportRequest('/report/summary?from=0&to=1'), makeEnv({ REPORT_TOKEN: '' }))).status, 401);
  assert.equal(fetchMock.calls.length, 0);
});

test('звіт: воронка за період і збої сайту, без персональних даних', async () => {
  fetchMock = mockFetch();
  const env = makeEnv();
  for (let i = 0; i < 5; i++) await submit(env);
  await press(env, callbackUpdate({ leadId: 1, status: 'called', messageId: 101 }));
  await press(env, callbackUpdate({ leadId: 2, status: 'excursion', messageId: 102 }));
  await press(env, callbackUpdate({ leadId: 3, status: 'enrolled', messageId: 103 }));
  await press(env, callbackUpdate({ leadId: 4, status: 'refused', messageId: 104 }));

  const now = Date.now();
  const t0 = now - 3600000;
  await checkSite(env, t0, probe(false));
  await checkSite(env, t0 + 600000, probe(false));
  await checkSite(env, t0 + 1200000, probe(true));

  const res = await worker.fetch(reportRequest(`/report/summary?from=${now - 86400000}&to=${now + 60000}`), env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.leads, { received: 5, called: 4, excursion: 2, enrolled: 1, refused: 1, waiting: 1 });
  assert.deepEqual(body.site, { checks: 3, failed_checks: 2, incidents: 1, downtime_minutes: 20, down_now: false });
  assert.doesNotMatch(JSON.stringify(body), /\+380|Олена/); // «380» буває всередині міток часу

  const empty = await (await worker.fetch(reportRequest(`/report/summary?from=1&to=2`), env)).json();
  assert.deepEqual(empty.leads, { received: 0, called: 0, excursion: 0, enrolled: 0, refused: 0, waiting: 0 });
  assert.equal((await worker.fetch(reportRequest('/report/summary?from=5&to=1'), env)).status, 400);
});

test('звіт: надсилання тексту в групу', async () => {
  fetchMock = mockFetch();
  const env = makeEnv();
  const res = await worker.fetch(reportRequest('/report/send', { method: 'POST', body: { text: '🐧 Тиждень у Пінгві' } }), env);
  assert.equal(res.status, 200);
  assert.deepEqual(fetchMock.calls[0].payload.chat_id, CHAT_ID);
  assert.equal(fetchMock.calls[0].payload.text, '🐧 Тиждень у Пінгві');
  assert.equal(fetchMock.calls[0].payload.parse_mode, undefined);
  assert.equal((await worker.fetch(reportRequest('/report/send', { method: 'POST', body: { text: '' } }), env)).status, 400);
});

/* ---------- cron ---------- */

test('cron: кожні 10 хвилин — нагадування й перевірка сайту; вночі — очищення', async () => {
  fetchMock = mockFetch({ siteReply: () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } }) });
  const env = makeEnv();
  await worker.scheduled({ cron: '*/10 * * * *' }, env);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM site_checks').get().n, 1);
  await worker.scheduled({ cron: '30 1 * * *' }, env);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM site_checks').get().n, 1);
});
