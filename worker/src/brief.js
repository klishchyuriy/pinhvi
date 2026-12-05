/**
 * Ранковий бриф у групу «Заявки Пінгві»: робочі дні (Пн–Пт) о 8:00 за Києвом.
 * Складається за шаблоном, БЕЗ AI: цифри точні й ліміт не витрачається.
 * Запускається з cron «*\/10»: перша перевірка в 8:00–8:59 надсилає бриф; daily_jobs не дає надіслати двічі,
 * а якщо Telegram не прийняв — наступна перевірка за 10 хвилин спробує ще раз.
 *
 * Що в брифі: нові заявки за ніч (з 19:00 попереднього робочого дня, у понеділок — разом із вихідними),
 * кому передзвонити (заявки без жодного статусу; ім'я, дата й посилання на саму заявку з кнопками — без телефонів),
 * скільки екскурсій призначено за останні 14 днів (дати екскурсій з'являться на етапі 3) і короткий підсумок тижня.
 */

import { kyivParts, kyivToUtc, kyivIsoDate, formatKyivDateTime, WORK_END_HOUR, addIsoDays, periodAnchors } from './kyiv-time.js';
import { esc } from './message.js';
import { tg } from './telegram.js';
import { waitingLeads } from './tools.js';

export const BRIEF_HOUR = 8;
const JOB = 'morning_brief';
const MAX_LIST = 10;
// Статус «Екскурсія» лишається й після самої екскурсії, тож рахуємо лише призначені за останні 14 днів.
export const EXCURSION_WINDOW_DAYS = 14;

export const NOTHING_NEW_TEXT = 'Доброго ранку! Нових заявок немає, гарного дня 🐧';

/** Посилання на повідомлення в супергрупі (t.me/c/…); у звичайній групі посилань немає. */
export function messageLink(chatId, messageId) {
  const id = String(chatId || '');
  if (!id.startsWith('-100') || !messageId) return null;
  return `https://t.me/c/${id.slice(4)}/${messageId}`;
}

/** Початок «ночі»: 19:00 попереднього робочого дня за Києвом. */
export function nightStart(now) {
  const k = kyivParts(now);
  let day = kyivIsoDate(now);
  let weekday = k.weekday;
  do {
    day = addIsoDays(day, -1);
    weekday = (weekday + 6) % 7;
  } while (weekday === 0 || weekday === 6);
  const [y, m, d] = day.split('-').map(Number);
  return kyivToUtc(y, m, d, WORK_END_HOUR, 0);
}

async function weekStats(env, from, to) {
  return env.DB.prepare(
    `SELECT COUNT(*) AS received,
            COALESCE(SUM(max_stage >= 1), 0) AS called,
            COALESCE(SUM(max_stage >= 2), 0) AS excursion,
            COALESCE(SUM(max_stage >= 3), 0) AS enrolled
     FROM leads WHERE created_at >= ?1 AND created_at < ?2`,
  ).bind(from, to).first();
}

/** Текст брифу (HTML) на момент now. */
export async function buildBrief(env, now) {
  const since = nightStart(now);
  const night = await env.DB.prepare('SELECT COUNT(*) AS n FROM leads WHERE created_at >= ?1 AND created_at < ?2')
    .bind(since, now).first();
  const waiting = await waitingLeads(env);
  if (!night.n && !waiting.length) return NOTHING_NEW_TEXT;

  const excursions = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM leads WHERE status = 'excursion' AND pii_deleted_at IS NULL AND status_at >= ?1",
  ).bind(now - EXCURSION_WINDOW_DAYS * 86400000).first();

  const lines = ['☀️ <b>Доброго ранку!</b>', ''];
  lines.push(night.n ? `🆕 Нових заявок за ніч: ${night.n}` : '🆕 За ніч нових заявок немає');

  if (waiting.length) {
    lines.push('', `📞 <b>Кому передзвонити (${waiting.length}):</b>`);
    for (const l of waiting.slice(0, MAX_LIST)) {
      const link = messageLink(l.chat_id, l.message_id);
      const name = esc(l.parent || 'Без імені');
      lines.push(`• ${link ? `<a href="${link}">${name}</a>` : name} — ${formatKyivDateTime(l.created_at)}`);
    }
    if (waiting.length > MAX_LIST) lines.push(`…і ще ${waiting.length - MAX_LIST}`);
  }

  if (excursions.n) lines.push('', `📅 Призначені екскурсії: ${excursions.n}`);

  // Підсумок тижня: з понеділка до зараз; у понеділок — за минулий тиждень.
  const a = periodAnchors(now);
  const monday = kyivParts(now).weekday === 1;
  const [from, label] = monday ? [a.lastWeek[0], 'Минулий тиждень'] : [a.thisWeek[0], 'Цей тиждень'];
  const to = monday ? a.thisWeek[0] : addIsoDays(a.today, 1);
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  const w = await weekStats(env, kyivToUtc(fy, fm, fd), kyivToUtc(ty, tm, td));
  lines.push('', w.received
    ? `📊 ${label}: заявок ${w.received} → зателефонували ${w.called} → екскурсій ${w.excursion} → записались ${w.enrolled}`
    : `📊 ${label}: заявок поки немає`);
  return lines.join('\n');
}

/** Викликається з cron кожні 10 хвилин. Повертає true, якщо бриф надіслано саме зараз. */
export async function sendMorningBrief(env, now) {
  const k = kyivParts(now);
  if (k.weekday === 0 || k.weekday === 6 || k.hour !== BRIEF_HOUR) return false;
  const day = kyivIsoDate(now);
  const claimed = await env.DB.prepare(
    'INSERT INTO daily_jobs (job, day, done_at) VALUES (?1, ?2, ?3) ON CONFLICT DO NOTHING RETURNING job',
  ).bind(JOB, day, now).first();
  if (!claimed) return false;

  let sent = { ok: false };
  try {
    sent = await tg(env, 'sendMessage', {
      chat_id: env.TELEGRAM_CHAT_ID,
      text: await buildBrief(env, now),
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
    });
  } finally {
    if (!sent.ok) await env.DB.prepare('DELETE FROM daily_jobs WHERE job = ?1 AND day = ?2').bind(JOB, day).run();
  }
  if (sent.ok) console.log('morning_brief_sent');
  return sent.ok;
}
