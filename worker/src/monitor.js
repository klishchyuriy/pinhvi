/**
 * Перевірка сайту раз на 10 хвилин.
 * Не відкрився 2 перевірки поспіль → у групу «⚠️ Сайт не відкривається»;
 * знову відкрився → «✅ Сайт знову працює». Результати — у site_checks і site_incidents для щотижневого звіту.
 */

import { formatDuration } from './kyiv-time.js';
import { sendToGroup } from './telegram.js';

const DEFAULT_SITE_URL = 'https://pinhvi.com.ua/';
const CHECK_TIMEOUT_MS = 15000;
// Попередня перевірка вважається «сусідньою», якщо була не раніше ніж 25 хвилин тому (cron — кожні 10 хв).
const CONSECUTIVE_WINDOW_MS = 25 * 60 * 1000;
export const CHECKS_RETENTION_DAYS = 90;

export const SITE_DOWN_TEXT = [
  '⚠️ Сайт не відкривається',
  'pinhvi.com.ua не відповідає вже щонайменше 10 хвилин. Я перевіряю кожні 10 хвилин і напишу, щойно запрацює.',
].join('\n');

export function siteUpText(downMs) {
  return ['✅ Сайт знову працює', `Не відкривався приблизно ${formatDuration(downMs)}.`].join('\n');
}

/** Одна перевірка: сторінка має відповісти 200 і бути HTML. */
export async function probeSite(url) {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'pinhvi-uptime/1.0 (+https://pinhvi.com.ua)' },
      redirect: 'follow',
      cache: 'no-store',
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    await res.arrayBuffer(); // сторінка має завантажитися повністю
    const type = res.headers.get('Content-Type') || '';
    const ok = res.status === 200 && type.includes('text/html');
    return { ok, status: res.status, ms: Date.now() - started, error: ok ? null : `http_${res.status}` };
  } catch (e) {
    const error = e && e.name === 'TimeoutError' ? 'timeout' : String(e).slice(0, 200);
    return { ok: false, status: null, ms: Date.now() - started, error };
  }
}

export async function checkSite(env, now, probe = probeSite) {
  const result = await probe(env.SITE_URL || DEFAULT_SITE_URL);
  const db = env.DB;

  const previous = await db.prepare('SELECT at, ok FROM site_checks WHERE at < ?1 ORDER BY at DESC LIMIT 1')
    .bind(now).first();
  await db.prepare('INSERT INTO site_checks (at, ok, status, ms, error) VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(now, result.ok ? 1 : 0, result.status, result.ms, result.error).run();
  let open = await db.prepare('SELECT * FROM site_incidents WHERE ended_at IS NULL ORDER BY id DESC LIMIT 1').first();

  if (result.ok) {
    if (open) {
      await db.prepare('UPDATE site_incidents SET ended_at = ?1 WHERE id = ?2').bind(now, open.id).run();
      console.log('site_up', JSON.stringify({ incident: open.id, down_ms: now - open.started_at }));
      if (open.alerted) await sendToGroup(env, siteUpText(now - open.started_at));
    }
    return result;
  }

  console.warn('site_check_failed', JSON.stringify({ status: result.status, error: result.error, ms: result.ms }));
  if (!open && previous && !previous.ok && now - previous.at <= CONSECUTIVE_WINDOW_MS) {
    open = await db.prepare('INSERT INTO site_incidents (started_at) VALUES (?1) RETURNING *')
      .bind(previous.at).first();
  }
  if (open && !open.alerted) {
    const sent = await sendToGroup(env, SITE_DOWN_TEXT);
    if (sent.ok) await db.prepare('UPDATE site_incidents SET alerted = 1 WHERE id = ?1').bind(open.id).run();
  }
  return result;
}

export async function pruneSiteChecks(env, now) {
  await env.DB.prepare('DELETE FROM site_checks WHERE at < ?1')
    .bind(now - CHECKS_RETENTION_DAYS * 24 * 60 * 60 * 1000).run();
}

/**
 * Перевірки й збої сайту за період [from, to) — спільне для щотижневого звіту й AI-помічника.
 * Простій рахується лише в межах періоду; незакінчений збій — до now.
 */
export async function siteStats(db, from, to, now) {
  const checks = await db.prepare(
    'SELECT COUNT(*) AS total, COALESCE(SUM(ok = 0), 0) AS failed FROM site_checks WHERE at >= ?1 AND at < ?2',
  ).bind(from, to).first();
  const { results } = await db.prepare(
    `SELECT started_at, ended_at FROM site_incidents
     WHERE started_at < ?2 AND (ended_at IS NULL OR ended_at > ?1) ORDER BY started_at`,
  ).bind(from, to).all();
  const incidents = results || [];
  let downtime = 0;
  for (const i of incidents) {
    const end = Math.min(i.ended_at ?? now, to);
    downtime += Math.max(0, end - Math.max(i.started_at, from));
  }
  const open = await db.prepare('SELECT started_at FROM site_incidents WHERE ended_at IS NULL ORDER BY id DESC LIMIT 1').first();
  return { checks: checks.total, failed_checks: checks.failed, incidents, downtime_ms: downtime, open };
}
