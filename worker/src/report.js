/**
 * Захищені endpoint'и для щотижневого звіту (scripts/report/), ключ — секрет REPORT_TOKEN:
 *   GET  /report/summary?from=<ms>&to=<ms>  — воронка заявок і збої сайту за період, лише числа без персональних даних
 *   POST /report/send  {"text": "…"}        — надіслати готовий звіт у групу «Заявки Пінгві»
 */

import { sendToGroup } from './telegram.js';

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

  return json({ ok: false, error: 'not_found' }, 404);
}
