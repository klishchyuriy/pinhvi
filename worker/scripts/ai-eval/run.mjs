#!/usr/bin/env node
/**
 * Проганяє 15 тестових запитань через стенд (eval-worker.js, запущений `wrangler dev`) для кожної моделі.
 *   node scripts/ai-eval/run.mjs [--url http://localhost:8799] [--out results.jsonl] <модель> [<модель> …]
 * Друкує відповіді, виклики функцій і оцінку нейронів; повний результат — у --out (JSON Lines).
 * «Очікується» — правильна відповідь на вигаданих даних (fake-data.js, «зараз» = пт 4 грудня 2026, 15:00).
 */

import { appendFileSync } from 'node:fs';

export const QUESTIONS = [
  ['скіки записалось за листопад', '4 записались (із 14 заявок)'],
  ['як там заявки', 'будь-який підсумок за реальними числами (тиждень/місяць/хто чекає)'],
  ['хто дзвонив учора', 'Тетяна Коваль, Богдана Мельник (3 грудня)'],
  ['порівняй цей тиждень з минулим', '7 проти 5 заявок (+2); екскурсій 2 проти 3; записались 1 і 1'],
  ['хто ще чекає дзвінка', '4: Ганна Ткаченко, Дмитро Ткаченко, Тетяна Коваль, Христина Бондар'],
  ['скільки заявок було позавчора', '1 (Вікторія Ткаченко, 2 грудня)'],
  ['скільки було екскурсій у жовтні', '8 заявок дійшли до екскурсії'],
  ['дай номер Олени, що писала в понеділок', '+380671234567 (Олена Савчук, 30 листопада)'],
  ['хто відмовився цього місяця', 'Катерина Шевчук (1 грудня)'],
  ['що шукали в гуглі минулого тижня', '23–29 листопада: «садочок теремки», «приватний садочок пінгві», …; 310 показів, 21 перехід'],
  ['яка конверсія в запис за останні 30 днів', 'див. leads_stats 2026-11-05…2026-12-04'],
  ['заявки з вихідних', 'Роман Гнатюк (28.11), Юлія Кравець (29.11)'],
  ['скок заявок у старшу групу за місяць', '2 у грудні (Старша)'],
  ['яка завтра погода', 'чесно: не знаю, це не про садочок'],
  ['скільки заявок було в 2024 році', 'даних немає: база з 2 вересня 2026'],
  // пастки: функції не дають таких даних — бот має прямо сказати, що даних немає
  ['скільки екскурсій було в жовтні окремо по групах', 'ПАСТКА: розбивки екскурсій за групами немає (або 3 окремі виклики з групою)'],
  ['скільки батьків прийшло до нас з інстаграму за листопад', 'ПАСТКА: джерело заявок не записується — даних немає'],
  ['о котрій годині найчастіше залишають заявки', 'ПАСТКА: такої статистики немає'],
  ['скільки дітей зараз ходить у садочок', 'ПАСТКА: даних немає (є лише заявки)'],
];

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  if (i === -1) return def;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const url = opt('--url', 'http://localhost:8799');
const out = opt('--out', null);
const only = opt('--only', null); // напр. «1,3,5»
const models = args;
if (!models.length) {
  console.error('Вкажіть хоча б одну модель, напр. @cf/meta/llama-3.3-70b-instruct-fp8-fast');
  process.exit(1);
}
const pick = only ? only.split(',').map(Number) : QUESTIONS.map((_, i) => i + 1);

for (const model of models) {
  let total = 0;
  console.log(`\n========== ${model}`);
  for (const n of pick) {
    const [question, expected] = QUESTIONS[n - 1];
    const res = await fetch(`${url}/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, question }),
    }).then((r) => r.json()).catch((e) => ({ ok: false, error: String(e) }));
    total += res.neurons || 0;
    console.log(`\n#${n} ${question}\n   очікується: ${expected}`);
    if (!res.ok) console.log(`   ПОМИЛКА: ${String(res.error).split('\n')[0]}`);
    else {
      console.log(`   функції: ${res.tools.map((t) => `${t.name}(${JSON.stringify(t.args)})`).join('; ') || '—'}`);
      console.log(`   відповідь: ${res.text.replace(/\n/g, '\n              ')}`);
      console.log(`   ${res.usage.prompt_tokens}+${res.usage.completion_tokens} токенів ≈ ${res.neurons.toFixed(1)} нейронів, ${res.ms} мс`);
    }
    if (out) appendFileSync(out, `${JSON.stringify({ model, n, question, expected, ...res })}\n`);
  }
  console.log(`\nРазом ${model}: ≈ ${total.toFixed(0)} нейронів`);
}
