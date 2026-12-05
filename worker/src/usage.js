/**
 * Лічильники для лімітів помічника — лише числа, без текстів запитань і відповідей:
 *   bot_usage — скільки запитань поставила людина за київську добу (MAX_QUESTIONS_PER_DAY);
 *   ai_usage  — скільки нейронів Workers AI витрачено за добу UTC (безкоштовний ліміт обнуляється о 00:00 UTC).
 */

import { kyivIsoDate } from './kyiv-time.js';

export const MAX_QUESTIONS_PER_DAY = 20;
// Безкоштовно — 10 000 нейронів на добу; запас лишаємо на пораду у звіті й на неточність підрахунку.
export const DEFAULT_NEURON_BUDGET = 9000;

const utcDay = (now) => new Date(now).toISOString().slice(0, 10);

export function neuronBudget(env) {
  const n = Number(env.AI_DAILY_NEURON_BUDGET);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_NEURON_BUDGET;
}

/** Зараховує запитання людині. Повертає false, якщо денний ліміт уже вичерпано. */
export async function takeQuestion(env, userId, now) {
  const row = await env.DB.prepare(
    `INSERT INTO bot_usage (day, user_id, questions) VALUES (?1, ?2, 1)
     ON CONFLICT (day, user_id) DO UPDATE SET questions = questions + 1
     RETURNING questions`,
  ).bind(kyivIsoDate(now), userId).first();
  return row.questions <= MAX_QUESTIONS_PER_DAY;
}

/** Чи лишилися на сьогодні нейрони (за нашою оцінкою). */
export async function aiBudgetLeft(env, now) {
  const row = await env.DB.prepare('SELECT neurons FROM ai_usage WHERE day = ?1').bind(utcDay(now)).first();
  return !row || row.neurons < neuronBudget(env);
}

export async function addNeurons(env, now, neurons) {
  await env.DB.prepare(
    `INSERT INTO ai_usage (day, neurons, calls) VALUES (?1, ?2, 1)
     ON CONFLICT (day) DO UPDATE SET neurons = neurons + ?2, calls = calls + 1`,
  ).bind(utcDay(now), Math.max(0, Number(neurons) || 0)).run();
}

/** Workers AI сказав, що безкоштовний ліміт вичерпано: до кінця доби UTC більше не пробуємо. */
export async function markBudgetExhausted(env, now) {
  await env.DB.prepare(
    `INSERT INTO ai_usage (day, neurons, calls) VALUES (?1, ?2, 0)
     ON CONFLICT (day) DO UPDATE SET neurons = MAX(neurons, ?2)`,
  ).bind(utcDay(now), neuronBudget(env)).run();
}
