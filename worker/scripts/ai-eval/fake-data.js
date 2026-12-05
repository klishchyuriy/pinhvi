/**
 * Вигадані заявки для порівняння моделей і ручних перевірок помічника.
 * Жодних справжніх даних батьків: імена й телефони згенеровані.
 * «Зараз» для всіх перевірок — п'ятниця, 4 грудня 2026, 15:00 за Києвом.
 */

import { kyivToUtc } from '../../src/kyiv-time.js';

export const FAKE_NOW = kyivToUtc(2026, 12, 4, 15, 0);

const NAMES = ['Ірина', 'Марія', 'Тетяна', 'Наталія', 'Оксана', 'Юлія', 'Анна', 'Катерина', 'Світлана',
  'Вікторія', 'Андрій', 'Дмитро', 'Олег', 'Христина', 'Людмила', 'Софія', 'Ганна', 'Богдана', 'Роман', 'Галина'];
const SURNAMES = ['Коваль', 'Бондар', 'Ткаченко', 'Шевчук', 'Мельник', 'Кравець', 'Олійник', 'Лисенко', 'Гнатюк', 'Савчук'];
const GROUPS = ['Молодша', 'Старша', 'Ще не знаю'];

// Детермінований генератор, щоб дані щоразу були однакові.
function rng(seed) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

const lead = (y, m, d, h, min, parent, phone, group, status, maxStage) => ({
  created_at: kyivToUtc(y, m, d, h, min), parent, phone, group_name: group, status, max_stage: maxStage,
});

/** Останні два тижні — вручну, щоб на запитання були чіткі відповіді. */
const RECENT = [
  lead(2026, 11, 23, 10, 5, 'Світлана Мельник', '+380671110001', 'Старша', 'enrolled', 3),
  lead(2026, 11, 24, 18, 40, 'Андрій Бондар', '+380501110002', 'Молодша', 'excursion', 2),
  lead(2026, 11, 26, 9, 15, 'Ганна Олійник', '+380631110003', 'Ще не знаю', 'refused', 1),
  lead(2026, 11, 28, 11, 30, 'Роман Гнатюк', '+380671110004', 'Молодша', 'called', 1), // субота
  lead(2026, 11, 29, 20, 10, 'Юлія Кравець', '+380991110005', 'Старша', 'excursion', 2), // неділя
  lead(2026, 11, 30, 8, 45, 'Олена Савчук', '+380671234567', 'Молодша', 'called', 1), // понеділок
  lead(2026, 11, 30, 13, 20, 'Дмитро Лисенко', '+380501110007', 'Старша', 'enrolled', 3),
  lead(2026, 12, 1, 10, 0, 'Катерина Шевчук', '+380631110008', 'Молодша', 'refused', 1),
  lead(2026, 12, 2, 16, 55, 'Вікторія Ткаченко', '+380671110009', 'Старша', 'excursion', 2),
  lead(2026, 12, 3, 9, 30, 'Тетяна Коваль', '+380931110010', 'Молодша', null, 0), // учора, чекає
  lead(2026, 12, 3, 19, 25, 'Богдана Мельник', '+380681110011', 'Старша', 'called', 1), // учора ввечері
  lead(2026, 12, 4, 7, 50, 'Христина Бондар', '+380501110012', 'Ще не знаю', null, 0), // сьогодні вранці, чекає
];

/** Вересень – 22 листопада: згенеровано. */
function older() {
  const r = rng(20261204);
  const out = [];
  const start = kyivToUtc(2026, 9, 1, 0, 0);
  const end = kyivToUtc(2026, 11, 23, 0, 0);
  let t = start;
  while (true) {
    t += Math.round((1.2 + r() * 3.5) * 86400000);
    if (t >= end) break;
    const name = `${NAMES[Math.floor(r() * NAMES.length)]} ${SURNAMES[Math.floor(r() * SURNAMES.length)]}`;
    const phone = `+38067${String(2000000 + Math.floor(r() * 7999999)).padStart(7, '0')}`;
    const x = r();
    const [status, stage] = x < 0.25 ? ['enrolled', 3] : x < 0.45 ? ['excursion', 2] : x < 0.65 ? ['refused', 1] : x < 0.95 ? ['called', 1] : [null, 0];
    out.push({ created_at: t, parent: name, phone, group_name: GROUPS[Math.floor(r() * 3)], status, max_stage: stage });
  }
  return out;
}

export const FAKE_LEADS = [...older(), ...RECENT];

export const FAKE_GSC = [
  { week_start: '2026-11-02', clicks: 9, impressions: 140, queries: ['садочок теремки', 'приватний садок київ'] },
  { week_start: '2026-11-09', clicks: 12, impressions: 180, queries: ['садочок теремки', 'садок park land', 'пінгві садочок'] },
  { week_start: '2026-11-16', clicks: 15, impressions: 230, queries: ['садочок теремки', 'приватний садок теремки', 'пінгві'] },
  { week_start: '2026-11-23', clicks: 21, impressions: 310, queries: ['садочок теремки', 'приватний садочок пінгві', 'садок park land', 'дитсадок голосіївський район'] },
];

/** Перевірки сайту: останні 2 години все добре; 2 грудня 10:00–10:40 сайт не відкривався. */
const DOWN_FROM = kyivToUtc(2026, 12, 2, 10, 0);
const DOWN_TO = kyivToUtc(2026, 12, 2, 10, 40);
export const FAKE_SITE_CHECKS = [
  ...Array.from({ length: 12 }, (_, i) => [FAKE_NOW - (i + 1) * 600000, 1]),
  ...Array.from({ length: 4 }, (_, i) => [DOWN_FROM + i * 600000, 0]),
  [DOWN_TO, 1],
];

/** Записує вигадані дані в D1 (стирає попередні). */
export async function seed(db) {
  await db.batch([
    db.prepare('DELETE FROM lead_events'),
    db.prepare('DELETE FROM leads'),
    db.prepare('DELETE FROM gsc_weekly'),
    db.prepare('DELETE FROM site_checks'),
    db.prepare('DELETE FROM site_incidents'),
  ]);
  const stmts = FAKE_LEADS.map((l, i) => db.prepare(
    `INSERT INTO leads (created_at, parent, phone, group_name, chat_id, message_id, status, status_by, status_at, max_stage)
     VALUES (?1, ?2, ?3, ?4, '-1001234567890', ?5, ?6, ?7, ?8, ?9)`,
  ).bind(l.created_at, l.parent, l.phone, l.group_name, 1000 + i, l.status,
    l.status ? 'Адміністратор' : null, l.status ? l.created_at + 3600000 : null, l.max_stage));
  stmts.push(...FAKE_GSC.map((w) => db.prepare(
    'INSERT INTO gsc_weekly (week_start, clicks, impressions, queries, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)',
  ).bind(w.week_start, w.clicks, w.impressions, JSON.stringify(w.queries), FAKE_NOW)));
  stmts.push(...FAKE_SITE_CHECKS.map(([at, ok]) => db.prepare(
    'INSERT INTO site_checks (at, ok, status, ms) VALUES (?1, ?2, ?3, 120)',
  ).bind(at, ok, ok ? 200 : 503)));
  stmts.push(db.prepare('INSERT INTO site_incidents (started_at, ended_at, alerted) VALUES (?1, ?2, 1)').bind(DOWN_FROM, DOWN_TO));
  await db.batch(stmts);
  return FAKE_LEADS.length;
}
