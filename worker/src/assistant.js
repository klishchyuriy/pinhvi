/**
 * AI-помічник: коротке запитання працівника → виклики read-only функцій (tools.js) → відповідь українською.
 * Модель отримує поточну дату й готові межі періодів, щоб не рахувати дати самій.
 * Тексти запитань і відповідей ніде не зберігаються.
 */

import { chat, toolFollowUp, estimateNeurons } from './ai.js';
import { TOOLS, toolSchemas, runTool } from './tools.js';
import { periodAnchors } from './kyiv-time.js';

const MAX_TOOL_ROUNDS = 3;
const MAX_CALLS_PER_ROUND = 3;
const MAX_ANSWER_TOKENS = 350;
const MAX_ANSWER_CHARS = 1200;
const MAX_CONTEXT_CHARS = 600;

/** Запитання прямо про телефони чи номери (лише тоді функції віддають телефони). */
export function asksForPhones(question) {
  return /телефон|номер|контакт|мобільн/i.test(String(question || ''));
}

/**
 * «Хто дзвонив / писав / звертався» — про батьків, які залишили заявку, а не про наш дзвінок.
 * Модель уперто додає фільтр «зателефонували», тож код його знімає (див. list_leads).
 */
export function asksWhoContactedUs(question) {
  return /(^|[\s,])хто(\s+з\s+батьків)?(\s+нам)?\s+(дзвонив|дзвонила|дзвонили|телефонував|телефонувала|телефонували|писав|писала|писали|звертав|звертала|звертались|звертався|зверталась)/i
    .test(String(question || ''));
}

export function systemPrompt(a) {
  return [
    'Ти — помічник адміністрації приватного дитячого садочка «Пінгві» (Київ). Тобі пишуть директорка й адміністратор.',
    'Заявка — це запис батьків на екскурсію через сайт. Шлях заявки: чекає дзвінка → зателефонували → екскурсія призначена → записались; або відмова.',
    'Ще ти знаєш, чи відкривається сайт садочка pinhvi.com.ua і чи були збої (його перевіряють раз на 10 хвилин).',
    `Зараз: ${a.now} (Київ). Сьогодні ${a.today}, вчора ${a.yesterday}. Цей тиждень ${a.thisWeek[0]}…${a.thisWeek[1]}, минулий ${a.lastWeek[0]}…${a.lastWeek[1]}. Останні вихідні ${a.weekend[0]}…${a.weekend[1]}. Цей місяць ${a.thisMonth[0]}…${a.thisMonth[1]}, минулий ${a.lastMonth[0]}…${a.lastMonth[1]}. Місяць без року — цьогорічний, якщо він уже почався, інакше торішній.`,
    '«Хто дзвонив / писав / звертався» — батьки, які залишили заявку (список заявок без фільтра статусу). «Кому ми подзвонили» — заявки зі статусом «зателефонували». «Як там заявки» — підсумок цього тижня і хто чекає дзвінка.',
    'Як відповідати:',
    '1. На запитання про заявки, сайт чи Гугл спершу виклич потрібну функцію. Дати передавай як РРРР-ММ-ДД.',
    '2. Називай лише числа, дати й імена з відповіді функцій. Сам нічого не рахуй, не додавай і не розбивай.',
    '3. Якщо у відповіді функцій немає потрібних даних чи розбивки — скажи: «Таких даних у мене немає».',
    '4. Якщо питання не про садочок — скажи, що допомагаєш лише із заявками, сайтом і статистикою садочка.',
    '5. Українською, 2–6 коротких рядків, просто й по-людськи. Дати словами («4 листопада»). Без англійських слів, без технічних термінів, без розмітки.',
  ].join('\n');
}

/** Прибирає розмітку й «роздуми», які деякі моделі додають до відповіді. */
export function cleanAnswer(text) {
  let s = String(text || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (s.length > MAX_ANSWER_CHARS) s = `${s.slice(0, MAX_ANSWER_CHARS).replace(/\s+\S*$/, '')}…`;
  return s;
}

/**
 * Відповідає на запитання. Повертає { text, neurons, usage, tools } (tools — назви й аргументи викликів,
 * лише для тестів і порівняння моделей; у логи не пишемо). Помилки моделі прокидаються далі (AiLimitError тощо).
 *   context — текст повідомлення бота, на яке людина відповіла (Reply), якщо є.
 */
export async function ask(env, { question, context, now, model, allowPhones = asksForPhones(question) }) {
  const anchors = periodAnchors(now);
  const ctx = { env, now, anchors, allowPhones, whoContactedUs: asksWhoContactedUs(question) };
  const messages = [{ role: 'system', content: systemPrompt(anchors) }];
  if (context) messages.push({ role: 'assistant', content: String(context).slice(0, MAX_CONTEXT_CHARS) });
  messages.push({ role: 'user', content: String(question).slice(0, 1000) });

  const schemas = toolSchemas(TOOLS);
  const usage = { prompt_tokens: 0, completion_tokens: 0 };
  let neurons = 0;
  const used = [];
  const add = (u) => {
    usage.prompt_tokens += u.prompt_tokens || 0;
    usage.completion_tokens += u.completion_tokens || 0;
    neurons += estimateNeurons(model, u);
  };

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const lastRound = round === MAX_TOOL_ROUNDS;
    const reply = await chat(env, model, { messages, tools: lastRound ? null : schemas, maxTokens: MAX_ANSWER_TOKENS });
    add(reply.usage);
    const calls = lastRound ? [] : reply.toolCalls.slice(0, MAX_CALLS_PER_ROUND);
    if (!calls.length) {
      return { text: cleanAnswer(reply.text), usage, neurons, tools: used };
    }
    const results = [];
    for (const call of calls) {
      used.push({ name: call.name, args: call.args });
      results.push(await runTool(ctx, call.name, call.args));
    }
    messages.push(...toolFollowUp({ ...reply, toolCalls: calls }, results));
  }
  /* недосяжно: останній раунд іде без функцій */
  return { text: '', usage, neurons, tools: used };
}
