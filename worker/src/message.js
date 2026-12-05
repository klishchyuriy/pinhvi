/** Тексти повідомлень про заявки й кнопки статусів. */

import { formatKyivDate, formatKyivDateTime } from './kyiv-time.js';

/**
 * Статуси заявки. label — повне формулювання в тексті повідомлення, button — короткий підпис кнопки
 * (щоб 2 кнопки в рядку повністю влазили на вузькому телефоні). stage — етап воронки
 * (відмова теж означає, що з батьками зв’язались).
 */
export const STATUSES = {
  called: { label: '📞 Зателефонували', button: '📞 Подзвонили', stage: 1 },
  excursion: { label: '📅 Екскурсія призначена', button: '📅 Екскурсія', stage: 2 },
  enrolled: { label: '✅ Записались', button: '✅ Записались', stage: 3 },
  refused: { label: '❌ Відмова', button: '❌ Відмова', stage: 1 },
};

export function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Повідомлення про нову заявку (поля після validate). */
export function formatMessage(f) {
  const or = (v) => (v ? esc(v) : '—');
  return [
    '🐧 <b>Нова заявка на екскурсію</b>',
    '',
    `<b>Ім’я:</b> ${esc(f.parent)}`,
    `<b>Телефон:</b> ${esc(f.phone)}`,
    `<b>Дитина:</b> ${or(f.child)}`,
    `<b>Група:</b> ${or(f.group)}`,
    `<b>Зручний час:</b> ${or(f.time)}`,
    `<b>Коментар:</b> ${or(f.comment)}`,
  ].join('\n');
}

const MAX_HISTORY = 4;

/**
 * Повний текст повідомлення заявки з рядком статусу.
 * lead — рядок таблиці leads, events — її lead_events за часом (від старих до нових).
 */
export function leadMessage(lead, events = []) {
  const lines = lead.pii_deleted_at
    ? [
      `🐧 <b>Заявка на екскурсію від ${formatKyivDate(lead.created_at)}</b>`,
      '',
      '<i>Контакти видалено автоматично: минуло 12 місяців.</i>',
      `<b>Група:</b> ${lead.group_name ? esc(lead.group_name) : '—'}`,
    ]
    : [formatMessage({
      parent: lead.parent,
      phone: lead.phone,
      child: lead.child,
      group: lead.group_name,
      time: lead.time_pref,
      comment: lead.comment,
    })];

  lines.push('');
  const current = STATUSES[lead.status];
  if (!current) {
    lines.push('<b>Статус:</b> 🆕 Нова, чекає дзвінка');
  } else {
    lines.push(`<b>Статус:</b> ${current.label}`);
    lines.push(`<i>${esc(lead.status_by || 'Хтось із команди')} · ${formatKyivDateTime(lead.status_at)}</i>`);
    const earlier = events.slice(0, -1).slice(-MAX_HISTORY).reverse();
    if (earlier.length) {
      lines.push('', 'Раніше:');
      for (const e of earlier) {
        const s = STATUSES[e.status];
        if (s) lines.push(`• ${s.label} — ${esc(e.by_name || 'хтось із команди')}, ${formatKyivDateTime(e.at)}`);
      }
    }
  }
  return lines.join('\n');
}

/** Кнопки під заявкою: 2 × 2. callback_data — «st:<id заявки>:<статус>» (до 64 байтів). */
export function statusKeyboard(leadId) {
  const b = (code) => ({ text: STATUSES[code].button, callback_data: `st:${leadId}:${code}` });
  return { inline_keyboard: [[b('called'), b('excursion')], [b('enrolled'), b('refused')]] };
}

export const REMINDER_TEXT = [
  '⏰ Нагадування: на цю заявку ще не зателефонували.',
  'Коли поговорите з батьками, натисніть під заявкою «📞 Подзвонили».',
].join('\n');
