/**
 * Міні-CRM: заявки в D1, кнопки статусів, нагадування й видалення персональних даних.
 * Прив'язка DB (D1) — у wrangler.toml, таблиці — у migrations/.
 */

import { leadMessage, statusKeyboard, STATUSES, REMINDER_TEXT } from './message.js';
import { reminderDueAt, monthsBefore } from './kyiv-time.js';
import { tg } from './telegram.js';

export const PII_RETENTION_MONTHS = 12;
const CALLBACK_RE = /^st:(\d{1,12}):(called|excursion|enrolled|refused)$/;

/** Зберігає нову заявку. Повертає рядок leads або null, якщо база недоступна (заявка все одно піде в групу). */
export async function createLead(env, fields, now) {
  if (!env.DB) return null;
  try {
    return await env.DB.prepare(
      `INSERT INTO leads (created_at, parent, phone, child, group_name, time_pref, comment, remind_due_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) RETURNING *`,
    ).bind(
      now, fields.parent, fields.phone, fields.child || null, fields.group || null,
      fields.time || null, fields.comment || null, reminderDueAt(now),
    ).first();
  } catch (e) {
    console.error('db_error', 'create_lead', String(e));
    return null;
  }
}

/** Запам'ятовує, яким повідомленням заявка пішла в групу (щоб потім його оновлювати). */
export async function attachMessage(env, leadId, chatId, messageId) {
  try {
    await env.DB.prepare('UPDATE leads SET chat_id = ?1, message_id = ?2 WHERE id = ?3')
      .bind(String(chatId), messageId, leadId).run();
  } catch (e) {
    console.error('db_error', 'attach_message', leadId, String(e));
  }
}

/** Заявка не дійшла в Telegram — прибираємо її, щоб не було нагадувань про невидиму заявку. */
export async function dropLead(env, leadId) {
  try {
    await env.DB.prepare('DELETE FROM leads WHERE id = ?1').bind(leadId).run();
  } catch (e) {
    console.error('db_error', 'drop_lead', leadId, String(e));
  }
}

function personName(user) {
  if (!user) return 'Хтось із команди';
  const full = [user.first_name, user.last_name].filter(Boolean).join(' ').trim();
  const name = full || (user.username ? `@${user.username}` : 'Хтось із команди');
  return name.slice(0, 64);
}

function answer(env, callbackId, text, showAlert = false) {
  return tg(env, 'answerCallbackQuery', {
    callback_query_id: callbackId,
    ...(text ? { text, show_alert: showAlert } : {}),
  });
}

async function loadEvents(env, leadId) {
  const { results } = await env.DB.prepare(
    'SELECT status, by_name, at FROM lead_events WHERE lead_id = ?1 ORDER BY at, id',
  ).bind(leadId).all();
  return results || [];
}

/** Натискання кнопки статусу під заявкою (update з webhook Telegram). */
export async function handleCallback(env, update) {
  const cq = update && update.callback_query;
  if (!cq || !cq.id) return;

  const msg = cq.message;
  const chatId = msg && msg.chat && msg.chat.id;
  if (chatId === undefined || String(chatId) !== String(env.TELEGRAM_CHAT_ID || '').trim()) {
    console.warn('callback_foreign_chat');
    await answer(env, cq.id, 'Ці кнопки працюють лише в групі «Заявки Пінгві».', true);
    return;
  }

  const match = CALLBACK_RE.exec(cq.data || '');
  if (!match) {
    await answer(env, cq.id);
    return;
  }
  const leadId = Number(match[1]);
  const code = match[2];
  const status = STATUSES[code];

  if (!env.DB) {
    await answer(env, cq.id, 'Не вдалося зберегти статус. Спробуйте ще раз за хвилину.', true);
    return;
  }

  const lead = await env.DB.prepare('SELECT * FROM leads WHERE id = ?1').bind(leadId).first();
  if (!lead || lead.chat_id !== String(chatId) || lead.message_id !== msg.message_id) {
    await answer(env, cq.id, 'Цю заявку не знайдено.', true);
    return;
  }
  if (lead.pii_deleted_at) {
    await answer(env, cq.id, 'Заявка старша за 12 місяців, її контакти вже видалено.', true);
    return;
  }
  if (lead.status === code) {
    await answer(env, cq.id, `Статус уже такий: ${status.label}`);
    return;
  }

  const now = Date.now();
  const by = personName(cq.from);
  try {
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE leads SET status = ?1, status_by = ?2, status_at = ?3, max_stage = MAX(max_stage, ?4) WHERE id = ?5`,
      ).bind(code, by, now, status.stage, leadId),
      env.DB.prepare(
        'INSERT INTO lead_events (lead_id, status, by_name, by_user_id, at) VALUES (?1, ?2, ?3, ?4, ?5)',
      ).bind(leadId, code, by, cq.from && cq.from.id ? cq.from.id : null, now),
    ]);
  } catch (e) {
    console.error('db_error', 'set_status', leadId, String(e));
    await answer(env, cq.id, 'Не вдалося зберегти статус. Спробуйте ще раз за хвилину.', true);
    return;
  }

  const updated = { ...lead, status: code, status_by: by, status_at: now };
  const edit = await tg(env, 'editMessageText', {
    chat_id: lead.chat_id,
    message_id: lead.message_id,
    text: leadMessage(updated, await loadEvents(env, leadId)),
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    reply_markup: statusKeyboard(leadId),
  });
  console.log('status_changed', JSON.stringify({ lead: leadId, status: code, edited: edit.ok }));
  await answer(env, cq.id, `Готово: ${status.label}`);
}

/**
 * Нагадує в групі про заявки, на які ще не натиснули жодної кнопки, коли настав remind_due_at.
 * Кожна заявка нагадується один раз; якщо Telegram не прийняв нагадування — спробуємо через 10 хвилин.
 */
export async function sendReminders(env, now) {
  const { results } = await env.DB.prepare(
    `UPDATE leads SET reminded_at = ?1
     WHERE id IN (
       SELECT id FROM leads
       WHERE status IS NULL AND reminded_at IS NULL AND pii_deleted_at IS NULL
         AND message_id IS NOT NULL AND remind_due_at <= ?1
       ORDER BY id LIMIT 20)
     RETURNING id, chat_id, message_id`,
  ).bind(now).all();

  for (const lead of results || []) {
    const sent = await tg(env, 'sendMessage', {
      chat_id: lead.chat_id,
      text: REMINDER_TEXT,
      reply_parameters: { message_id: lead.message_id, allow_sending_without_reply: true },
    });
    if (sent.ok) {
      console.log('reminder_sent', lead.id);
    } else {
      await env.DB.prepare('UPDATE leads SET reminded_at = NULL WHERE id = ?1').bind(lead.id).run();
    }
  }
}

/**
 * Видаляє ім'я, телефон, дані дитини й коментар із заявок, старших за 12 місяців,
 * і прибирає їх (разом із кнопками) зі старого повідомлення в групі. Статус і дата лишаються для статистики.
 */
export async function deleteOldPersonalData(env, now) {
  const cutoff = monthsBefore(now, PII_RETENTION_MONTHS);
  let total = 0;
  for (let round = 0; round < 5; round++) {
    const { results } = await env.DB.prepare(
      `UPDATE leads SET parent = NULL, phone = NULL, child = NULL, comment = NULL, pii_deleted_at = ?1
       WHERE id IN (SELECT id FROM leads WHERE pii_deleted_at IS NULL AND created_at < ?2 ORDER BY id LIMIT 100)
       RETURNING *`,
    ).bind(now, cutoff).all();
    const rows = results || [];
    for (const lead of rows) {
      if (!lead.message_id || !lead.chat_id) continue;
      // Без reply_markup Telegram прибирає кнопки. Якщо повідомлення вже видалили вручну — нічого страшного.
      await tg(env, 'editMessageText', {
        chat_id: lead.chat_id,
        message_id: lead.message_id,
        text: leadMessage(lead, await loadEvents(env, lead.id)),
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
      });
    }
    total += rows.length;
    if (rows.length < 100) break;
  }
  if (total) console.log('pii_deleted', total);
  return total;
}
