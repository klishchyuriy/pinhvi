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

/* ---------- календарні дні за Києвом (для помічника й брифу) ---------- */

const pad = (n) => String(n).padStart(2, '0');
const WEEKDAYS = ['неділя', 'понеділок', 'вівторок', 'середа', 'четвер', 'пʼятниця', 'субота'];

/** Київська дата моменту ms у вигляді «2026-12-04». */
export function kyivIsoDate(ms) {
  const k = kyivParts(ms);
  return `${k.y}-${pad(k.m)}-${pad(k.d)}`;
}

/** «2026-12-04» → { y, m, d } або null, якщо це не справжня дата. */
export function parseIsoDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '').trim());
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
  return { y, m: mo, d };
}

/** «2026-12-04» + n днів → «2026-12-05». */
export function addIsoDays(iso, n) {
  const p = parseIsoDate(iso);
  const t = new Date(Date.UTC(p.y, p.m - 1, p.d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** Початок київської доби «2026-12-04» (ms UTC). */
export function kyivDayStart(iso) {
  const p = parseIsoDate(iso);
  return kyivToUtc(p.y, p.m, p.d, 0, 0);
}

/** «4 грудня» або «4 грудня 2025», якщо рік не поточний. */
export function formatIsoDay(iso, currentYear) {
  const p = parseIsoDate(iso);
  return `${p.d} ${MONTHS[p.m - 1]}${p.y === currentYear ? '' : ` ${p.y}`}`;
}

/** Період «з … по …» включно, людською мовою: «1–30 листопада», «28 листопада – 4 грудня». */
export function formatIsoRange(from, to, currentYear) {
  if (from === to) return formatIsoDay(from, currentYear);
  const a = parseIsoDate(from), b = parseIsoDate(to);
  if (a.y === b.y && a.m === b.m) return `${a.d}–${formatIsoDay(to, currentYear)}`;
  if (a.y === b.y) return `${formatIsoDay(from, b.y)} – ${formatIsoDay(to, currentYear)}`;
  return `${formatIsoDay(from, -1)} – ${formatIsoDay(to, -1)}`;
}

/**
 * Опорні дати для відносних періодів («вчора», «минулого тижня», «за листопад»):
 * модель отримує їх готовими, щоб не рахувати дати самій. Тиждень — Пн–Нд.
 */
export function periodAnchors(now) {
  const k = kyivParts(now);
  const today = kyivIsoDate(now);
  const mondayOffset = (k.weekday + 6) % 7;
  const weekStart = addIsoDays(today, -mondayOffset);
  const monthStart = `${k.y}-${pad(k.m)}-01`;
  const prevMonthEnd = addIsoDays(monthStart, -1);
  const lastDay = new Date(Date.UTC(k.y, k.m, 0)).getUTCDate();
  return {
    now: `${WEEKDAYS[k.weekday]}, ${k.d} ${MONTHS[k.m - 1]} ${k.y}, ${k.hour}:${pad(k.minute)}`,
    today,
    yesterday: addIsoDays(today, -1),
    thisWeek: [weekStart, addIsoDays(weekStart, 6)],
    lastWeek: [addIsoDays(weekStart, -7), addIsoDays(weekStart, -1)],
    // останні вихідні: ці, якщо сьогодні субота чи неділя, інакше минулі
    weekend: k.weekday === 6 ? [today, addIsoDays(today, 1)]
      : k.weekday === 0 ? [addIsoDays(today, -1), today]
        : [addIsoDays(weekStart, -2), addIsoDays(weekStart, -1)],
    thisMonth: [monthStart, `${k.y}-${pad(k.m)}-${pad(lastDay)}`],
    lastMonth: [`${prevMonthEnd.slice(0, 8)}01`, prevMonthEnd],
    year: k.y,
  };
}
