import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { runTool } from '../src/tools.js';
import { periodAnchors, kyivToUtc } from '../src/kyiv-time.js';
import { asksForPhones, asksWhoContactedUs } from '../src/assistant.js';
import { normalize, toolFollowUp, isLimitError } from '../src/ai.js';
import { makeEnv, mockFetch, makeAI, openai } from './helpers.js';

let fetchMock;
afterEach(() => fetchMock && fetchMock.restore());

const req = (path, body, token = 'report-token', method = 'POST') => new Request(`https://w.example${path}`, {
  method,
  headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});

/* ---------- POST /report/gsc ---------- */

test('/report/gsc: лише з ключем; зберігає тижні; запити попереднього тижня не затираються', async () => {
  const env = makeEnv();
  const weeks = [
    { week_start: '2026-11-30', clicks: 27, impressions: 340, queries: ['садочок теремки'] },
    { week_start: '2026-11-23', clicks: 19, impressions: 300, queries: ['пінгві'] },
  ];
  assert.equal((await worker.fetch(req('/report/gsc', { weeks }, null), env)).status, 401);
  assert.equal((await worker.fetch(req('/report/gsc', { weeks }, 'wrong'), env)).status, 401);

  const res = await worker.fetch(req('/report/gsc', { weeks }), env);
  assert.deepEqual(await res.json(), { ok: true, saved: 2 });
  await worker.fetch(req('/report/gsc', { weeks: [{ week_start: '2026-11-23', clicks: 20, impressions: 301 }] }), env);
  const rows = env.DB.sqlite.prepare('SELECT week_start, clicks, impressions, queries FROM gsc_weekly ORDER BY week_start').all();
  assert.deepEqual(rows.map((r) => ({ ...r })), [
    { week_start: '2026-11-23', clicks: 20, impressions: 301, queries: '["пінгві"]' },
    { week_start: '2026-11-30', clicks: 27, impressions: 340, queries: '["садочок теремки"]' },
  ]);
});

test('/report/gsc: неправильні дані — 400', async () => {
  const env = makeEnv();
  for (const body of [{}, { weeks: [] }, { weeks: [{ week_start: '2026-12-01', clicks: 1, impressions: 1 }] }, // вівторок
    { weeks: [{ week_start: '2026-11-30', clicks: -1, impressions: 1 }] },
    { weeks: [{ week_start: '2026-11-30', clicks: 1, impressions: 1, queries: 'x' }] }]) {
    assert.equal((await worker.fetch(req('/report/gsc', body), env)).status, 400, JSON.stringify(body));
  }
});

/* ---------- POST /report/advice ---------- */

const ADVICE_BODY = {
  week: '30 листопада – 6 грудня',
  leads: { received: 6, called: 6, excursion: 3, enrolled: 2, refused: 0, waiting: 0 },
  google: { impressions: 340, clicks: 27, impressions_prev: 300, clicks_prev: 19, queries: ['садочок теремки'] },
};

test('/report/advice: одна порада за цифрами тижня', async () => {
  const ai = makeAI([openai('«Покажіть в Інстаграмі, як минає ранок у молодшій групі.»')]);
  const env = makeEnv({ AI: ai });
  assert.equal((await worker.fetch(req('/report/advice', ADVICE_BODY, null), env)).status, 401);
  const res = await worker.fetch(req('/report/advice', ADVICE_BODY), env);
  assert.deepEqual(await res.json(), { ok: true, advice: 'Покажіть в Інстаграмі, як минає ранок у молодшій групі.' });
  const { messages, tools } = ai.calls[0].input;
  assert.equal(tools, undefined);
  assert.match(messages[1].content, /отримали 6, зателефонували 6, екскурсій 3, записались 2/);
  assert.match(messages[1].content, /показів 340 \(тижнем раніше 300\)/);
  assert.match(messages[1].content, /садочок теремки/);
  assert.ok(env.DB.sqlite.prepare('SELECT neurons FROM ai_usage').get().neurons > 0);
});

test('/report/advice: латиниця, задовга відповідь, помилка чи ліміт AI — без поради, не падає', async () => {
  const cases = [
    openai('Post more on Instagram.'),
    openai('Порада '.repeat(60)),
    new Error('AiError: 3040: Capacity temporarily exceeded'),
    new Error('AiError: 4006: you have used up your daily free allocation of 10,000 neurons'),
  ];
  for (const reply of cases) {
    const env = makeEnv({ AI: makeAI([reply]) });
    const res = await worker.fetch(req('/report/advice', ADVICE_BODY), env);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: false, error: 'no_advice' });
  }
  const env = makeEnv(); // без прив'язки AI
  assert.deepEqual(await (await worker.fetch(req('/report/advice', ADVICE_BODY), env)).json(), { ok: false, error: 'no_advice' });
  assert.equal((await worker.fetch(req('/report/advice', { week: 'x' }), makeEnv({ AI: makeAI() }))).status, 400);
});

/* ---------- функції помічника ---------- */

const NOW = kyivToUtc(2026, 12, 4, 15, 0); // п'ятниця

function ctxWith(leads, extra = {}) {
  const env = makeEnv();
  for (const [i, l] of leads.entries()) {
    env.DB.sqlite.prepare(
      `INSERT INTO leads (created_at, parent, phone, group_name, chat_id, message_id, status, max_stage, pii_deleted_at)
       VALUES (?, ?, ?, ?, '-1', ?, ?, ?, ?)`,
    ).run(l.at, l.parent ?? 'Ім’я', l.phone ?? '+380500000000', l.group ?? 'Молодша', i + 1, l.status ?? null, l.stage ?? 0, l.deleted ?? null);
  }
  return { env, now: NOW, anchors: periodAnchors(NOW), allowPhones: false, ...extra };
}

test('leads_stats: готові числа й відсотки, фільтр групи, межі періоду за Києвом', async () => {
  const ctx = ctxWith([
    { at: kyivToUtc(2026, 11, 1, 0, 0), status: 'enrolled', stage: 3 },
    { at: kyivToUtc(2026, 11, 30, 23, 59), status: 'excursion', stage: 2, group: 'Старша' },
    { at: kyivToUtc(2026, 12, 1, 0, 0) }, // уже грудень
    { at: kyivToUtc(2026, 10, 31, 23, 59), status: 'refused', stage: 1 }, // ще жовтень
  ]);
  const nov = await runTool(ctx, 'leads_stats', { from: '2026-11-01', to: '2026-11-30' });
  assert.equal(nov.period, '1–30 листопада');
  assert.deepEqual([nov.leads_received, nov.reached_by_phone, nov.excursion_scheduled, nov.enrolled, nov.percent_enrolled], [2, 2, 2, 1, 50]);
  const senior = await runTool(ctx, 'leads_stats', { from: '2026-11-01', to: '2026-11-30', group: 'старша' });
  assert.equal(senior.leads_received, 1);
  assert.equal((await runTool(ctx, 'leads_stats', { from: '2024-01-01', to: '2024-12-31' })).note,
    'Заявки записуються в базу лише з 31 жовтня; про раніші даних немає.');
  assert.match((await runTool(ctx, 'leads_stats', { from: 'листопад', to: '2026-11-30' })).error, /YYYY-MM-DD/);
  assert.match((await runTool(ctx, 'leads_stats', { from: '2026-11-01', to: '2026-11-30', group: 'Ясла' })).error, /Групи/);
  assert.match((await runTool(ctx, 'nope', {})).error, /Немає функції/);
});

test('compare_periods: різниця вже порахована', async () => {
  const ctx = ctxWith([
    { at: kyivToUtc(2026, 12, 1, 10, 0) }, { at: kyivToUtc(2026, 12, 2, 10, 0) },
    { at: kyivToUtc(2026, 11, 24, 10, 0), status: 'enrolled', stage: 3 },
  ]);
  const r = await runTool(ctx, 'compare_periods', { from1: '2026-11-30', to1: '2026-12-06', from2: '2026-11-23', to2: '2026-11-29' });
  assert.equal(r.first.leads_received, 2);
  assert.equal(r.second.leads_received, 1);
  assert.deepEqual(r.difference_first_minus_second, { leads_received: 1, reached_by_phone: -1, excursion_scheduled: -1, enrolled: -1, refused: 0 });
});

test('list_leads / waiting_for_call: ім’я, дата, статус; без телефонів; видалені контакти не показуються', async () => {
  const ctx = ctxWith([
    { at: kyivToUtc(2026, 12, 3, 9, 30), parent: 'Тетяна Коваль' },
    { at: kyivToUtc(2026, 12, 3, 19, 25), parent: 'Богдана Мельник', status: 'called', stage: 1 },
    { at: kyivToUtc(2025, 11, 1, 9, 0), parent: null, phone: null, deleted: NOW },
  ]);
  const y = await runTool(ctx, 'list_leads', { from: '2026-12-03', to: '2026-12-03', with_phones: true });
  assert.equal(y.total, 2);
  assert.deepEqual(y.leads[0], { name: 'Богдана Мельник', date: '3 грудня о 19:25', group: 'Молодша', status: 'зателефонували' });
  assert.match(y.note, /прямо питають/);

  const called = await runTool(ctx, 'list_leads', { from: '2026-12-03', to: '2026-12-03', status: 'contacted' });
  assert.deepEqual(called.leads.map((l) => l.name), ['Богдана Мельник']);
  // «хто дзвонив учора» — це батьки, що залишили заявку: фільтр «зателефонували» знімається
  const who = await runTool({ ...ctx, whoContactedUs: true }, 'list_leads', { from: '2026-12-03', to: '2026-12-03', status: 'contacted' });
  assert.equal(who.total, 2);

  const w = await runTool({ ...ctx, allowPhones: true }, 'waiting_for_call', { with_phones: true });
  assert.equal(w.total, 1);
  assert.deepEqual(w.leads[0], { name: 'Тетяна Коваль', date: '3 грудня о 9:30', group: 'Молодша', status: 'чекає дзвінка', phone: '+380500000000', waiting: '1 день' });
  const old = await runTool(ctx, 'list_leads', { from: '2025-11-01', to: '2025-11-01' });
  assert.equal(old.leads[0].name, '(контакти видалено через 12 місяців)');
});

test('google_stats: останні тижні з різницею; без даних — пояснення', async () => {
  const ctx = ctxWith([]);
  assert.match((await runTool(ctx, 'google_stats', {})).note, /ще немає/);
  ctx.env.DB.sqlite.prepare("INSERT INTO gsc_weekly VALUES ('2026-11-16', 15, 230, '[\"пінгві\"]', 1), ('2026-11-23', 21, 310, '[\"садочок теремки\"]', 1)").run();
  const g = await runTool(ctx, 'google_stats', { weeks: 1 });
  assert.deepEqual(g.weeks, [{ week: '23–29 листопада', impressions: 310, clicks: 21, top_queries: ['садочок теремки'], impressions_change: 80, clicks_change: 6 }]);
});

/* ---------- site_status ---------- */

function siteCtx({ checks = [], incidents = [] } = {}) {
  const ctx = ctxWith([]);
  const db = ctx.env.DB.sqlite;
  for (const [at, ok] of checks) db.prepare('INSERT INTO site_checks (at, ok, status, ms) VALUES (?, ?, ?, 100)').run(at, ok ? 1 : 0, ok ? 200 : 503);
  for (const [start, end] of incidents) db.prepare('INSERT INTO site_incidents (started_at, ended_at, alerted) VALUES (?, ?, 1)').run(start, end);
  return ctx;
}
const MIN = 60000;

test('site_status: працює зараз, збої за тиждень із тривалістю', async () => {
  const ctx = siteCtx({
    checks: [[NOW - 20 * MIN, true], [NOW - 10 * MIN, true], [NOW - 5 * MIN, true], [kyivToUtc(2026, 12, 2, 10, 0), false]],
    incidents: [
      [kyivToUtc(2026, 12, 2, 10, 0), kyivToUtc(2026, 12, 2, 10, 40)],
      [kyivToUtc(2026, 11, 10, 9, 0), kyivToUtc(2026, 11, 10, 11, 0)], // поза тижнем
    ],
  });
  const r = await runTool(ctx, 'site_status', {});
  assert.deepEqual(r, {
    site: 'pinhvi.com.ua',
    right_now: 'працює',
    last_check: '4 грудня о 14:55',
    period: '28 листопада – 4 грудня',
    checks: 4,
    failed_checks: 1,
    outages: 1,
    total_downtime: '40 хв',
    outages_list: [{ started: '2 грудня о 10:00', ended: '2 грудня о 10:40', duration: '40 хв' }],
  });
  assert.equal(r.note, undefined);
  const nov = await runTool(ctx, 'site_status', { from: '2026-11-01', to: '2026-11-30' });
  assert.equal(nov.outages, 1);
  assert.equal(nov.total_downtime, '2 год');
  assert.match(nov.note, /перевірок немає/); // у тесті за листопад перевірок немає, лише збій
});

test('site_status: сайт лежить зараз — «не відкривається з …», збій ще триває', async () => {
  const ctx = siteCtx({
    checks: [[NOW - 20 * MIN, false], [NOW - 10 * MIN, false]],
    incidents: [[NOW - 20 * MIN, null]],
  });
  const r = await runTool(ctx, 'site_status', {});
  assert.equal(r.right_now, 'не відкривається з 4 грудня о 14:40');
  assert.deepEqual(r.outages_list, [{ started: '4 грудня о 14:40', ended: 'ще триває', duration: '20 хв' }]);
  assert.equal(r.total_downtime, '20 хв');
});

test('site_status: одна невдала перевірка ще не збій; без перевірок і давні дані — чесні примітки', async () => {
  const blip = await runTool(siteCtx({ checks: [[NOW - 15 * MIN, true], [NOW - 5 * MIN, false]] }), 'site_status', {});
  assert.equal(blip.right_now, 'остання перевірка не вдалася, повторна — за 10 хвилин');
  assert.equal(blip.outages, 0);
  assert.equal(blip.total_downtime, 'збоїв не було');

  const none = await runTool(siteCtx(), 'site_status', {});
  assert.equal(none.right_now, 'перевірок ще не було');
  assert.equal(none.last_check, undefined);
  assert.match(none.note, /За цей період перевірок немає/);

  const stale = await runTool(siteCtx({ checks: [[NOW - 3 * 3600000, true]] }), 'site_status', { from: '2026-06-01', to: '2026-12-04' });
  assert.match(stale.note, /Остання перевірка була давно/);
  assert.match(stale.note, /зберігаються 90 днів/);
  assert.match((await runTool(siteCtx(), 'site_status', { from: 'вчора' })).error, /YYYY-MM-DD/);
});

test('про сайт модель знає з промту, функція site_status є в переліку', async () => {
  const { systemPrompt } = await import('../src/assistant.js');
  const { toolSchemas } = await import('../src/tools.js');
  assert.match(systemPrompt(periodAnchors(NOW)), /чи відкривається сайт садочка pinhvi\.com\.ua/);
  assert.ok(toolSchemas().some((t) => t.function.name === 'site_status'));
});

test('розпізнавання запитань про телефони й «хто дзвонив»', () => {
  assert.equal(asksForPhones('дай номер Олени'), true);
  assert.equal(asksForPhones('скинь телефони тих, хто чекає'), true);
  assert.equal(asksForPhones('хто чекає дзвінка'), false);
  assert.equal(asksWhoContactedUs('хто дзвонив учора'), true);
  assert.equal(asksWhoContactedUs('А хто писав у понеділок?'), true);
  assert.equal(asksWhoContactedUs('кому ми подзвонили вчора'), false);
});

test('periodAnchors: тижні Пн–Нд, вихідні, місяці', () => {
  const a = periodAnchors(NOW);
  assert.equal(a.now, 'пʼятниця, 4 грудня 2026, 15:00');
  assert.deepEqual([a.yesterday, a.thisWeek, a.lastWeek, a.weekend, a.lastMonth],
    ['2026-12-03', ['2026-11-30', '2026-12-06'], ['2026-11-23', '2026-11-29'], ['2026-11-28', '2026-11-29'], ['2026-11-01', '2026-11-30']]);
  assert.deepEqual(periodAnchors(kyivToUtc(2026, 12, 6, 10, 0)).weekend, ['2026-12-05', '2026-12-06']);
  assert.deepEqual(periodAnchors(kyivToUtc(2027, 1, 2, 10, 0)).lastMonth, ['2026-12-01', '2026-12-31']);
});

test('перехідник AI: обидва формати, аргументи — рядком JSON, помилка ліміту', () => {
  const o = normalize(openai('', [{ name: 'f', args: { a: 1 } }]));
  assert.deepEqual(o.toolCalls, [{ id: 'call_0', name: 'f', args: { a: 1 } }]);
  const follow = toolFollowUp(o, [{ ok: 1 }]);
  assert.equal(follow[0].tool_calls[0].function.arguments, '{"a":1}');
  assert.deepEqual(follow[1], { role: 'tool', tool_call_id: 'call_0', name: 'f', content: '{"ok":1}' });
  const l = normalize({ response: 'hi', tool_calls: [{ name: 'g', arguments: '{"b":2}' }] });
  assert.deepEqual([l.text, l.toolCalls[0].args], ['hi', { b: 2 }]);
  assert.equal(isLimitError(new Error('AiError: 4006: you have used up your daily free allocation')), true);
  assert.equal(isLimitError(new Error('AiError: 3040: Capacity')), false);
});
