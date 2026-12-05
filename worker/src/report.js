/**
 * Захищені endpoint'и для щотижневого звіту (scripts/report/), ключ — секрет REPORT_TOKEN:
 *   GET  /report/summary?from=<ms>&to=<ms>  — воронка заявок і збої сайту за період, лише числа без персональних даних
 *   POST /report/send  {"text": "…"}        — надіслати готовий звіт у групу «Заявки Пінгві»
 *   POST /report/gsc   {"weeks": [{week_start, clicks, impressions, queries?}]} — зберегти статистику Google
 *                                            за тиждень у D1, щоб помічник міг на неї відповідати
 *   POST /report/advice {"week", "leads", "google"} — одна коротка порада від AI за цифрами тижня;
 *                                            {"ok": false} — якщо AI недоступний (звіт тоді йде без поради)
 */

import { sendToGroup } from './telegram.js';
import { chat, AiLimitError, DEFAULT_MODEL, estimateNeurons } from './ai.js';
import { cleanAnswer } from './assistant.js';
import { aiBudgetLeft, addNeurons, markBudgetExhausted } from './usage.js';
import { parseIsoDate } from './kyiv-time.js';

const MAX_RANGE_MS = 62 * 24 * 60 * 60 * 1000;
const MAX_TEXT = 4000;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

/** Порівняння за сталий час (через SHA-256, щоб не залежати від довжини). */
export async function safeEqual(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(String(a))),
    crypto.subtle.digest('SHA-256', enc.encode(String(b))),
  ]);
  const ax = new Uint8Array(x), ay = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < ax.length; i++) diff |= ax[i] ^ ay[i];
  return diff === 0;
}

async function authorized(request, env) {
  const expected = String(env.REPORT_TOKEN || '').trim();
  if (!expected) return false;
  const header = request.headers.get('Authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  return safeEqual(token, expected);
}

export async function summary(env, from, to, now) {
  const db = env.DB;
  const leads = await db.prepare(
    `SELECT COUNT(*) AS received,
            COALESCE(SUM(max_stage >= 1), 0) AS called,
            COALESCE(SUM(max_stage >= 2), 0) AS excursion,
            COALESCE(SUM(max_stage >= 3), 0) AS enrolled,
            COALESCE(SUM(status = 'refused'), 0) AS refused,
            COALESCE(SUM(status IS NULL), 0) AS waiting
     FROM leads WHERE created_at >= ?1 AND created_at < ?2`,
  ).bind(from, to).first();

  const checks = await db.prepare(
    'SELECT COUNT(*) AS total, COALESCE(SUM(ok = 0), 0) AS failed FROM site_checks WHERE at >= ?1 AND at < ?2',
  ).bind(from, to).first();

  const { results: incidents } = await db.prepare(
    `SELECT started_at, ended_at FROM site_incidents
     WHERE started_at < ?2 AND (ended_at IS NULL OR ended_at > ?1) ORDER BY started_at`,
  ).bind(from, to).all();

  let downtime = 0;
  for (const i of incidents || []) {
    const end = Math.min(i.ended_at ?? now, to);
    downtime += Math.max(0, end - Math.max(i.started_at, from));
  }
  const openNow = await db.prepare('SELECT 1 AS x FROM site_incidents WHERE ended_at IS NULL LIMIT 1').first();

  return {
    ok: true,
    from,
    to,
    leads: {
      received: leads.received, called: leads.called, excursion: leads.excursion,
      enrolled: leads.enrolled, refused: leads.refused, waiting: leads.waiting,
    },
    site: {
      checks: checks.total,
      failed_checks: checks.failed,
      incidents: (incidents || []).length,
      downtime_minutes: Math.round(downtime / 60000),
      down_now: Boolean(openNow),
    },
  };
}

export async function handleReport(request, env, pathname) {
  if (!(await authorized(request, env))) return json({ ok: false, error: 'unauthorized' }, 401);
  if (!env.DB) return json({ ok: false, error: 'not_configured' }, 500);

  if (pathname === '/report/summary') {
    if (request.method !== 'GET') return json({ ok: false, error: 'method_not_allowed' }, 405);
    const url = new URL(request.url);
    const from = Number(url.searchParams.get('from'));
    const to = Number(url.searchParams.get('to'));
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to <= from || to - from > MAX_RANGE_MS) {
      return json({ ok: false, error: 'bad_range' }, 400);
    }
    return json(await summary(env, from, to, Date.now()));
  }

  if (pathname === '/report/send') {
    if (request.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ ok: false, error: 'bad_request' }, 400);
    }
    const text = body && typeof body.text === 'string' ? body.text.trim() : '';
    if (!text || text.length > MAX_TEXT) return json({ ok: false, error: 'bad_text' }, 400);
    const sent = await sendToGroup(env, text);
    if (!sent.ok) return json({ ok: false, error: 'delivery_failed' }, 502);
    console.log('report_sent', sent.result && sent.result.message_id);
    return json({ ok: true });
  }

  if (pathname === '/report/gsc') {
    if (request.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);
    const body = await request.json().catch(() => null);
    const weeks = parseGscWeeks(body);
    if (!weeks) return json({ ok: false, error: 'bad_request' }, 400);
    await saveGscWeeks(env, weeks, Date.now());
    return json({ ok: true, saved: weeks.length });
  }

  if (pathname === '/report/advice') {
    if (request.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || !body.leads || typeof body.leads !== 'object') {
      return json({ ok: false, error: 'bad_request' }, 400);
    }
    const advice = await weeklyAdvice(env, body, Date.now());
    return json(advice ? { ok: true, advice } : { ok: false, error: 'no_advice' });
  }

  return json({ ok: false, error: 'not_found' }, 404);
}

/* ---------- статистика Google для помічника ---------- */

const int = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);

/** Перевіряє {"weeks": [...]}: понеділок YYYY-MM-DD, цілі невід'ємні числа, до 10 запитів по ≤100 символів. */
export function parseGscWeeks(body) {
  const weeks = body && Array.isArray(body.weeks) ? body.weeks : null;
  if (!weeks || !weeks.length || weeks.length > 8) return null;
  const out = [];
  for (const w of weeks) {
    const p = w && parseIsoDate(w.week_start);
    if (!p || new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay() !== 1) return null;
    const clicks = int(w.clicks), impressions = int(w.impressions);
    if (clicks === null || impressions === null) return null;
    let queries = null;
    if (w.queries !== undefined && w.queries !== null) {
      if (!Array.isArray(w.queries)) return null;
      queries = w.queries.filter((q) => typeof q === 'string' && q.trim()).slice(0, 10).map((q) => q.trim().slice(0, 100));
    }
    out.push({ week_start: w.week_start, clicks, impressions, queries });
  }
  return out;
}

/** Зберігає тижні; якщо цього разу запитів немає (попередній тиждень) — лишає збережені раніше. */
export async function saveGscWeeks(env, weeks, now) {
  await env.DB.batch(weeks.map((w) => env.DB.prepare(
    `INSERT INTO gsc_weekly (week_start, clicks, impressions, queries, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT (week_start) DO UPDATE SET clicks = excluded.clicks, impressions = excluded.impressions,
       queries = COALESCE(excluded.queries, gsc_weekly.queries), updated_at = excluded.updated_at`,
  ).bind(w.week_start, w.clicks, w.impressions, w.queries ? JSON.stringify(w.queries) : null, now)));
}

/* ---------- порада у звіті ---------- */

const ADVICE_SYSTEM = [
  'Ти досвідчений маркетолог приватного дитячого садочка «Пінгві» в Києві.',
  'За цифрами минулого тижня дай ОДНУ коротку практичну пораду на цей тиждень: що зробити, щоб було більше заявок чи записів.',
  'Наприклад: тема допису в Інстаграмі, як швидше передзвонювати батькам, що показати на екскурсії.',
  'Не пропонуй знижок, акцій, безкоштовних занять чи інших умов: ти не знаєш цін і правил садочка.',
  'Вимоги: одне-два речення, до 200 символів; простими словами (без «конверсія», «трафік», «лід»); лише українською, без жодного слова латиницею; не вигадуй чисел; без вступу й лапок.',
].join('\n');

const MAX_ADVICE_CHARS = 300;

function adviceInput(body) {
  const l = body.leads || {};
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const lines = [
    `Тиждень: ${String(body.week || 'минулий').slice(0, 60)}.`,
    `Заявки: отримали ${n(l.received)}, зателефонували ${n(l.called)}, екскурсій ${n(l.excursion)}, записались ${n(l.enrolled)}, відмовились ${n(l.refused)}, ще чекають дзвінка ${n(l.waiting)}.`,
  ];
  const g = body.google;
  if (g && typeof g === 'object' && Number.isFinite(Number(g.impressions))) {
    lines.push(`Гугл: показів ${n(g.impressions)} (тижнем раніше ${n(g.impressions_prev)}), переходів ${n(g.clicks)} (тижнем раніше ${n(g.clicks_prev)}).`);
    const q = Array.isArray(g.queries) ? g.queries.filter((x) => typeof x === 'string').slice(0, 5).map((x) => x.slice(0, 80)) : [];
    if (q.length) lines.push(`Найчастіші запити в Гуглі: ${q.join('; ')}.`);
  } else {
    lines.push('Статистики Гугла цього тижня немає.');
  }
  return lines.join('\n');
}

/** Порада або null (AI недоступний, ліміт вичерпано, відповідь не підходить). */
export async function weeklyAdvice(env, body, now) {
  if (!env.AI) return null;
  const model = env.AI_MODEL || DEFAULT_MODEL;
  try {
    if (!(await aiBudgetLeft(env, now))) return null;
    const reply = await chat(env, model, {
      messages: [{ role: 'system', content: ADVICE_SYSTEM }, { role: 'user', content: adviceInput(body) }],
      maxTokens: 200,
    });
    await addNeurons(env, now, estimateNeurons(model, reply.usage));
    const text = cleanAnswer(reply.text).replace(/^[«"“]+|[»"”]+$/g, '').replace(/\s+/g, ' ').trim();
    if (!text || text.length > MAX_ADVICE_CHARS || /[A-Za-z]/.test(text)) {
      console.warn('advice_rejected', text.length);
      return null;
    }
    return text;
  } catch (e) {
    if (e instanceof AiLimitError) await markBudgetExhausted(env, now).catch(() => {});
    console.error('advice_error', String((e && e.message) || e).slice(0, 160));
    return null;
  }
}
