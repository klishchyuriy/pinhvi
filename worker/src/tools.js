/**
 * Read-only функції, які викликає AI-помічник. Модель НЕ пише SQL і НЕ рахує сама:
 * функції повертають готові числа, відсотки й різниці. Періоди — київські дати «YYYY-MM-DD» включно.
 *
 * Телефони батьків функції віддають лише тоді, коли в самому запитанні людина прямо питає
 * про телефон чи номер (ctx.allowPhones; перевіряє код, а не модель). Інакше — лише ім'я, дата, статус.
 *
 * site_status — чи відкривається сайт і збої за період (дані перевірки раз на 10 хвилин, monitor.js).
 *
 * Щоб додати функцію (наприклад, на етапі 3 — екскурсії), достатньо дописати її в TOOLS:
 * { name, description, parameters (JSON Schema), run(ctx, args) }.
 */

import {
  parseIsoDate, kyivDayStart, addIsoDays, kyivIsoDate, formatIsoRange, formatKyivDateTime, formatDuration,
} from './kyiv-time.js';
import { siteStats, CHECKS_RETENTION_DAYS } from './monitor.js';

const MAX_RANGE_DAYS = 800;
const MAX_ROWS = 15;
const GROUPS = ['Молодша', 'Старша', 'Ще не знаю'];

export const STATUS_WORDS = {
  new: 'чекає дзвінка',
  called: 'зателефонували',
  excursion: 'екскурсія призначена',
  enrolled: 'записались',
  refused: 'відмова',
};

/**
 * Назви статусів для моделі. «contacted» замість «called»: інакше модель плутає
 * «хто дзвонив» (батьки залишили заявку) з «кому ми подзвонили».
 */
const STATUS_FILTER = {
  waiting: 'new', contacted: 'called', excursion: 'excursion', enrolled: 'enrolled', refused: 'refused',
};

const statusWord = (code) => STATUS_WORDS[code || 'new'] || STATUS_WORDS.new;

export function plural(n, one, few, many) {
  const a = Math.abs(n) % 100, b = a % 10;
  if (b === 1 && a !== 11) return one;
  if (b >= 2 && b <= 4 && (a < 12 || a > 14)) return few;
  return many;
}

/** «менше години», «5 год», «3 дні». */
export function formatWaiting(ms) {
  const hours = Math.floor(ms / 3600000);
  if (hours < 1) return 'менше години';
  if (hours < 24) return `${hours} год`;
  const days = Math.floor(hours / 24);
  return `${days} ${plural(days, 'день', 'дні', 'днів')}`;
}

const pct = (part, whole) => (whole ? Math.round((part / whole) * 100) : 0);

class ToolInputError extends Error {}

/** Перевіряє період і переводить його в [from, to) у мілісекундах. */
function period(from, to) {
  if (!parseIsoDate(from) || !parseIsoDate(to)) throw new ToolInputError('Дати мають бути у вигляді YYYY-MM-DD.');
  if (from > to) [from, to] = [to, from];
  const start = kyivDayStart(from);
  const end = kyivDayStart(addIsoDays(to, 1));
  if (end - start > MAX_RANGE_DAYS * 86400000) throw new ToolInputError('Період задовгий.');
  return { from, to, start, end };
}

function groupFilter(group) {
  if (!group) return null;
  const g = GROUPS.find((x) => x.toLowerCase() === String(group).trim().toLowerCase());
  if (!g) throw new ToolInputError(`Групи: ${GROUPS.join(', ')}.`);
  return g;
}

async function dataSince(env) {
  const row = await env.DB.prepare('SELECT MIN(created_at) AS first FROM leads').first();
  return row && row.first ? kyivIsoDate(row.first) : null;
}

async function stats(ctx, from, to, group) {
  const p = period(from, to);
  const g = groupFilter(group);
  const row = await ctx.env.DB.prepare(
    `SELECT COUNT(*) AS received,
            COALESCE(SUM(max_stage >= 1), 0) AS called,
            COALESCE(SUM(max_stage >= 2), 0) AS excursion,
            COALESCE(SUM(max_stage >= 3), 0) AS enrolled,
            COALESCE(SUM(status = 'refused'), 0) AS refused,
            COALESCE(SUM(status IS NULL), 0) AS waiting
     FROM leads WHERE created_at >= ?1 AND created_at < ?2 AND (?3 IS NULL OR group_name = ?3)`,
  ).bind(p.start, p.end, g).first();
  const out = {
    period: formatIsoRange(p.from, p.to, ctx.anchors.year),
    ...(g ? { group: g } : {}),
    leads_received: row.received,
    reached_by_phone: row.called,
    excursion_scheduled: row.excursion,
    enrolled: row.enrolled,
    refused: row.refused,
    still_waiting_for_call: row.waiting,
    percent_enrolled: pct(row.enrolled, row.received),
    percent_excursion: pct(row.excursion, row.received),
  };
  const since = await dataSince(ctx.env);
  if (!since) out.note = 'У базі ще немає жодної заявки.';
  else if (p.from < since) out.note = `Заявки записуються в базу лише з ${formatIsoRange(since, since, ctx.anchors.year)}; про раніші даних немає.`;
  return out;
}

function leadRow(ctx, lead, withPhone) {
  const row = {
    name: lead.pii_deleted_at ? '(контакти видалено через 12 місяців)' : lead.parent,
    date: formatKyivDateTime(lead.created_at),
    group: lead.group_name || 'не вказано',
    status: statusWord(lead.status),
  };
  if (withPhone && lead.phone) row.phone = lead.phone;
  return row;
}

function phoneNote(ctx, args) {
  return args.with_phones && !ctx.allowPhones
    ? { note: 'Телефони показую лише тоді, коли про них прямо питають.' }
    : {};
}

export const TOOLS = [
  {
    name: 'leads_stats',
    description: 'Counts of excursion requests (leads) created in a period: received, reached by phone, excursion scheduled, enrolled, refused, still waiting, ready percentages. For one group pass group; for a split by groups call once per group.',
    parameters: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'First day, YYYY-MM-DD (Kyiv)' },
        to: { type: 'string', description: 'Last day inclusive, YYYY-MM-DD' },
        group: { type: 'string', enum: GROUPS, description: 'Only if the user names a group' },
      },
      required: ['from', 'to'],
    },
    run: (ctx, a) => stats(ctx, a.from, a.to, a.group),
  },
  {
    name: 'compare_periods',
    description: 'Compare lead counts of two periods (e.g. this week vs last week). Returns both and ready differences.',
    parameters: {
      type: 'object',
      properties: {
        from1: { type: 'string', description: 'Period 1 first day YYYY-MM-DD' },
        to1: { type: 'string', description: 'Period 1 last day' },
        from2: { type: 'string', description: 'Period 2 first day' },
        to2: { type: 'string', description: 'Period 2 last day' },
      },
      required: ['from1', 'to1', 'from2', 'to2'],
    },
    run: async (ctx, a) => {
      const first = await stats(ctx, a.from1, a.to1);
      const second = await stats(ctx, a.from2, a.to2);
      const keys = ['leads_received', 'reached_by_phone', 'excursion_scheduled', 'enrolled', 'refused'];
      const difference = Object.fromEntries(keys.map((k) => [k, first[k] - second[k]]));
      return { first, second, difference_first_minus_second: difference };
    },
  },
  {
    name: 'list_leads',
    description: 'List leads created in a period (parent name, date, group, status), newest first. «Хто дзвонив/писав/звертався» = parents who left a lead: call WITHOUT status. Set with_phones only if the user explicitly asks for phone numbers.',
    parameters: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'First day YYYY-MM-DD' },
        to: { type: 'string', description: 'Last day inclusive YYYY-MM-DD' },
        status: { type: 'string', enum: Object.keys(STATUS_FILTER), description: 'Only when asked about a current status: waiting = nobody called yet, contacted = we phoned them. Not for «хто дзвонив/писав»' },
        group: { type: 'string', enum: GROUPS, description: 'Only if the user names a group' },
        with_phones: { type: 'boolean' },
      },
      required: ['from', 'to'],
    },
    run: async (ctx, a) => {
      const p = period(a.from, a.to);
      const g = groupFilter(a.group);
      // «хто дзвонив/писав» — усі заявки за період, без фільтра «зателефонували» (див. asksWhoContactedUs)
      const status = ctx.whoContactedUs && a.status === 'contacted' ? null : STATUS_FILTER[a.status] || null;
      const { results } = await ctx.env.DB.prepare(
        `SELECT * FROM leads WHERE created_at >= ?1 AND created_at < ?2
           AND (?3 IS NULL OR (?3 = 'new' AND status IS NULL) OR status = ?3)
           AND (?4 IS NULL OR group_name = ?4)
         ORDER BY created_at DESC`,
      ).bind(p.start, p.end, status, g).all();
      const rows = results || [];
      const withPhone = Boolean(a.with_phones && ctx.allowPhones);
      return {
        period: formatIsoRange(p.from, p.to, ctx.anchors.year),
        meaning: status
          ? `Батьки, які залишили заявку за цей період і зараз мають статус «${STATUS_WORDS[status]}»`
          : 'Усі батьки, які залишили заявку (звернулися до нас) за цей період; status — що з заявкою зараз',
        total: rows.length,
        leads: rows.slice(0, MAX_ROWS).map((l) => leadRow(ctx, l, withPhone)),
        ...(rows.length > MAX_ROWS ? { not_shown: rows.length - MAX_ROWS } : {}),
        ...phoneNote(ctx, a),
      };
    },
  },
  {
    name: 'waiting_for_call',
    description: 'All leads nobody has called yet (any date), oldest first, with how long they wait. Use for "who still waits / whom to call back".',
    parameters: {
      type: 'object',
      properties: { with_phones: { type: 'boolean', description: 'Only if the user explicitly asks for numbers' } },
    },
    run: async (ctx, a) => {
      const rows = await waitingLeads(ctx.env);
      const withPhone = Boolean(a.with_phones && ctx.allowPhones);
      return {
        total: rows.length,
        leads: rows.slice(0, MAX_ROWS).map((l) => ({
          ...leadRow(ctx, l, withPhone), waiting: formatWaiting(ctx.now - l.created_at),
        })),
        ...(rows.length > MAX_ROWS ? { not_shown: rows.length - MAX_ROWS } : {}),
        ...phoneNote(ctx, a),
      };
    },
  },
  {
    name: 'google_stats',
    description: 'Google search statistics for the site by week (Mon–Sun): impressions, clicks, top search queries. Latest weeks first.',
    parameters: {
      type: 'object',
      properties: { weeks: { type: 'integer', description: 'How many recent weeks, 1–8, default 2' } },
    },
    run: async (ctx, a) => {
      const n = Math.min(8, Math.max(1, Number(a.weeks) || 2));
      const { results } = await ctx.env.DB.prepare(
        'SELECT * FROM gsc_weekly ORDER BY week_start DESC LIMIT ?1',
      ).bind(n + 1).all();
      const rows = results || [];
      if (!rows.length) return { note: 'Статистики Google ще немає: вона з’являється після щотижневого звіту.' };
      return {
        weeks: rows.slice(0, n).map((w, i) => {
          const prev = rows[i + 1];
          const week = {
            week: formatIsoRange(w.week_start, addIsoDays(w.week_start, 6), ctx.anchors.year),
            impressions: w.impressions,
            clicks: w.clicks,
            top_queries: safeJson(w.queries),
          };
          if (prev && prev.week_start === addIsoDays(w.week_start, -7)) {
            week.impressions_change = w.impressions - prev.impressions;
            week.clicks_change = w.clicks - prev.clicks;
          }
          return week;
        }),
      };
    },
  },
  {
    name: 'site_status',
    description: 'Whether the kindergarten website pinhvi.com.ua opens right now and its outages in a period (checked automatically every 10 minutes). Without dates — the last 7 days.',
    parameters: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Optional first day YYYY-MM-DD' },
        to: { type: 'string', description: 'Optional last day inclusive YYYY-MM-DD' },
      },
    },
    run: (ctx, a) => siteStatus(ctx, a),
  },
];

const MAX_OUTAGES = 5;
const STALE_CHECK_MS = 30 * 60 * 1000;

/** Чи відкривається сайт зараз і збої за період — з перевірок раз на 10 хвилин (monitor.js). */
async function siteStatus(ctx, a) {
  const to = a.to || ctx.anchors.today;
  const p = period(a.from || addIsoDays(to, -6), to);
  const db = ctx.env.DB;
  const s = await siteStats(db, p.start, p.end, ctx.now);
  const last = await db.prepare('SELECT at, ok FROM site_checks WHERE at <= ?1 ORDER BY at DESC LIMIT 1').bind(ctx.now).first();

  let rightNow;
  if (!last) rightNow = 'перевірок ще не було';
  else if (s.open) rightNow = `не відкривається з ${formatKyivDateTime(s.open.started_at)}`;
  else if (!last.ok) rightNow = 'остання перевірка не вдалася, повторна — за 10 хвилин';
  else rightNow = 'працює';

  const out = {
    site: 'pinhvi.com.ua',
    right_now: rightNow,
    ...(last ? { last_check: formatKyivDateTime(last.at) } : {}),
    period: formatIsoRange(p.from, p.to, ctx.anchors.year),
    checks: s.checks,
    failed_checks: s.failed_checks,
    outages: s.incidents.length,
    total_downtime: s.incidents.length ? formatDuration(s.downtime_ms) : 'збоїв не було',
  };
  if (s.incidents.length) {
    out.outages_list = s.incidents.slice(-MAX_OUTAGES).map((i) => ({
      started: formatKyivDateTime(i.started_at),
      ended: i.ended_at ? formatKyivDateTime(i.ended_at) : 'ще триває',
      duration: formatDuration((i.ended_at ?? ctx.now) - i.started_at),
    }));
  }
  const notes = [];
  if (!s.checks) notes.push('За цей період перевірок немає, тож про роботу сайту тоді даних немає.');
  if (last && ctx.now - last.at > STALE_CHECK_MS) notes.push('Остання перевірка була давно, дані можуть бути неточні.');
  if (p.start < ctx.now - CHECKS_RETENTION_DAYS * 86400000) {
    notes.push(`Окремі перевірки зберігаються ${CHECKS_RETENTION_DAYS} днів, збої — за весь час.`);
  }
  if (notes.length) out.note = notes.join(' ');
  return out;
}

function safeJson(s) {
  try {
    const v = JSON.parse(s || '[]');
    return Array.isArray(v) ? v.slice(0, 10) : [];
  } catch {
    return [];
  }
}

/** Заявки, на які ще не натиснули жодної кнопки (найстаріші першими). Спільне для функції й брифу. */
export async function waitingLeads(env) {
  const { results } = await env.DB.prepare(
    'SELECT * FROM leads WHERE status IS NULL AND pii_deleted_at IS NULL ORDER BY created_at',
  ).all();
  return results || [];
}

/** Опис функцій для моделі (формат OpenAI / Workers AI). */
export function toolSchemas(tools = TOOLS) {
  return tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

/** Виконує виклик функції. Помилки вводу повертає моделі як текст, щоб вона могла виправитися або чесно відповісти. */
export async function runTool(ctx, name, args) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { error: `Немає функції ${name}.` };
  try {
    return await tool.run(ctx, args && typeof args === 'object' ? args : {});
  } catch (e) {
    if (e instanceof ToolInputError) return { error: e.message };
    throw e;
  }
}
