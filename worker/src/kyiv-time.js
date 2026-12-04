/**
 * Київський час: робочі години, нагадування й дати «5 грудня о 14:32».
 * Перехід на літній/зимовий час враховує Intl (часовий пояс Europe/Kyiv).
 */

export const TZ = 'Europe/Kyiv';
export const WORK_START_HOUR = 8; // Пн–Пт 8:00–19:00
export const WORK_END_HOUR = 19;
export const REMIND_AFTER_MINUTES = 120; // 2 робочі години
export const OFF_HOURS_REMIND_HOUR = 9; // заявки з вечора й вихідних — о 9:00 найближчого робочого дня

const MONTHS = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня',
  'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];

const partsFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ, hourCycle: 'h23',
  year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
});

/** Київські «настінні» дата й час для моменту ms. weekday: 0 — неділя … 6 — субота. */
export function kyivParts(ms) {
  const p = {};
  for (const { type, value } of partsFormat.formatToParts(new Date(ms))) p[type] = value;
  const y = Number(p.year), m = Number(p.month), d = Number(p.day);
  return {
    y, m, d,
    hour: Number(p.hour), minute: Number(p.minute), second: Number(p.second),
    weekday: new Date(Date.UTC(y, m - 1, d)).getUTCDay(),
  };
}

function offsetAt(ms) {
  const p = kyivParts(ms);
  return Date.UTC(p.y, p.m - 1, p.d, p.hour, p.minute, p.second) - (ms - (((ms % 1000) + 1000) % 1000));
}

/** Момент (ms UTC) для київського часу y-m-d hour:minute. */
export function kyivToUtc(y, m, d, hour = 0, minute = 0) {
  const asUtc = Date.UTC(y, m - 1, d, hour, minute);
  const first = asUtc - offsetAt(asUtc);
  return asUtc - offsetAt(first);
}

const isWorkday = (weekday) => weekday >= 1 && weekday <= 5;

function addDays(day, n) {
  const t = new Date(Date.UTC(day.y, day.m - 1, day.d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), weekday: t.getUTCDay() };
}

function nextWorkday(day) {
  let next = addDays(day, 1);
  while (!isWorkday(next.weekday)) next = addDays(next, 1);
  return next;
}

/** Чи момент ms припадає на робочий час (Пн–Пт 8:00–19:00 за Києвом). */
export function isWorkingTime(ms) {
  const k = kyivParts(ms);
  const minutes = k.hour * 60 + k.minute;
  return isWorkday(k.weekday) && minutes >= WORK_START_HOUR * 60 && minutes < WORK_END_HOUR * 60;
}

/**
 * Коли нагадати про заявку, якщо на неї ще не натиснули жодної кнопки.
 * - Прийшла в робочий час: через 2 робочі години (неробочий час не рахується:
 *   заявка о 18:00 → 9:00 наступного робочого дня).
 * - Прийшла ввечері, вночі чи на вихідних: о 9:00 найближчого робочого дня.
 */
export function reminderDueAt(createdMs) {
  const k = kyivParts(createdMs);
  if (!isWorkingTime(createdMs)) {
    const beforeOpening = isWorkday(k.weekday) && k.hour < WORK_START_HOUR;
    const day = beforeOpening ? k : nextWorkday(k);
    return kyivToUtc(day.y, day.m, day.d, OFF_HOURS_REMIND_HOUR, 0);
  }
  let remaining = REMIND_AFTER_MINUTES * 60 * 1000;
  let cursor = createdMs;
  let day = k;
  for (;;) {
    const dayEnd = kyivToUtc(day.y, day.m, day.d, WORK_END_HOUR, 0);
    if (dayEnd - cursor >= remaining) return cursor + remaining;
    remaining -= dayEnd - cursor;
    day = nextWorkday(day);
    cursor = kyivToUtc(day.y, day.m, day.d, WORK_START_HOUR, 0);
  }
}

/** «5 грудня о 14:32» (київський час). */
export function formatKyivDateTime(ms) {
  const k = kyivParts(ms);
  return `${k.d} ${MONTHS[k.m - 1]} о ${k.hour}:${String(k.minute).padStart(2, '0')}`;
}

/** «5 грудня 2026» (київський час). */
export function formatKyivDate(ms) {
  const k = kyivParts(ms);
  return `${k.d} ${MONTHS[k.m - 1]} ${k.y}`;
}

/** Той самий момент на `months` календарних місяців раніше (для «старше 12 місяців»). */
export function monthsBefore(ms, months) {
  const t = new Date(ms);
  const day = t.getUTCDate();
  t.setUTCDate(1);
  t.setUTCMonth(t.getUTCMonth() - months);
  const lastDay = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(day, lastDay));
  return t.getTime();
}

/** «45 хв» / «2 год 10 хв». */
export function formatDuration(ms) {
  const total = Math.max(1, Math.round(ms / 60000));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (!h) return `${m} хв`;
  return m ? `${h} год ${m} хв` : `${h} год`;
}
