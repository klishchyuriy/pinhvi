import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { TEXTS } from '../src/bot.js';
import { MAX_QUESTIONS_PER_DAY } from '../src/usage.js';
import { kyivToUtc, kyivIsoDate } from '../src/kyiv-time.js';
import {
  makeEnv, mockFetch, webhookRequest, makeAI, openai, messageUpdate, entitiesFor, CHAT_ID, BOT_ID, ALLOWED,
} from './helpers.js';

let fetchMock;
afterEach(() => fetchMock && fetchMock.restore());

const BOT = { id: BOT_ID, is_bot: true, first_name: 'Пінгві', username: 'pinhvi_zayavky_bot' };

function botEnv(ai = makeAI([openai('За тиждень 2 заявки.')]), overrides = {}) {
  return makeEnv({ AI: ai, ALLOWED_USER_IDS: `${ALLOWED}, 8`, BOT_USERNAME: 'pinhvi_zayavky_bot', ...overrides });
}

async function say(env, opts) {
  const text = opts.text;
  const update = messageUpdate({ entities: text ? entitiesFor(text) : undefined, ...opts });
  const res = await worker.fetch(webhookRequest(update), env);
  assert.equal(res.status, 200);
}

const sent = () => fetchMock.calls.filter((c) => c.method === 'sendMessage');
const lastText = () => sent().at(-1).payload.text;

function addLead(env, { parent = 'Тетяна Коваль', phone = '+380931110010', at = Date.now() - 3600000, status = null } = {}) {
  env.DB.sqlite.prepare(
    `INSERT INTO leads (created_at, parent, phone, group_name, chat_id, message_id, status, max_stage)
     VALUES (?, ?, ?, 'Молодша', ?, 101, ?, 0)`,
  ).run(at, parent, phone, CHAT_ID, status);
}

/* ---------- кому бот відповідає ---------- */

test('у групі — відповідає на @згадку, Reply і текст без згадки ігнорує', async () => {
  fetchMock = mockFetch();
  const ai = makeAI([openai('Відповідь 1'), openai('Відповідь 2')]);
  const env = botEnv(ai);

  await say(env, { text: 'як там заявки' });
  assert.equal(ai.calls.length, 0);
  assert.equal(sent().length, 0);

  await say(env, { text: '@pinhvi_zayavky_bot як там заявки?' });
  assert.equal(ai.calls.length, 1);
  assert.equal(lastText(), 'Відповідь 1');
  assert.equal(sent().at(-1).payload.reply_parameters.message_id, 500);
  assert.equal(sent().at(-1).payload.parse_mode, undefined);
  const userMsg = ai.calls[0].input.messages.at(-1);
  assert.deepEqual(userMsg, { role: 'user', content: 'як там заявки?' });

  // Reply на відповідь бота — це продовження розмови: попередня відповідь іде моделі як контекст.
  await say(env, { text: 'а минулого?', replyTo: { message_id: 600, from: BOT, text: 'Відповідь 1' } });
  assert.equal(ai.calls.length, 2);
  assert.deepEqual(ai.calls[1].input.messages.slice(1), [
    { role: 'assistant', content: 'Відповідь 1' },
    { role: 'user', content: 'а минулого?' },
  ]);
});

test('Reply на заявку, нагадування чи повідомлення про сайт — розмова людей, бот мовчить', async () => {
  fetchMock = mockFetch();
  const ai = makeAI();
  const env = botEnv(ai);
  const lead = {
    message_id: 101, from: BOT, text: '🐧 Нова заявка на екскурсію\n\nІм’я: Олена',
    reply_markup: { inline_keyboard: [[{ text: '📞 Подзвонили', callback_data: 'st:1:called' }]] },
  };
  await say(env, { text: 'передзвоню після обіду', replyTo: lead });
  await say(env, { text: 'вже набирала', replyTo: { message_id: 102, from: BOT, text: '⏰ Нагадування: на цю заявку ще не зателефонували.' } });
  await say(env, { text: 'бачу', replyTo: { message_id: 103, from: BOT, text: '⚠️ Сайт не відкривається\n…' } });
  assert.equal(ai.calls.length, 0);
  assert.equal(sent().length, 0);

  // Але з явною @згадкою — це вже до бота (без тексту заявки в контексті).
  await say(env, { text: '@pinhvi_zayavky_bot скільки заявок сьогодні?', replyTo: lead });
  assert.equal(ai.calls.length, 1);
  assert.equal(ai.calls[0].input.messages.length, 2);
});

test('чужі люди, чужі групи — «службовий бот», AI не викликається', async () => {
  fetchMock = mockFetch();
  const ai = makeAI();
  const env = botEnv(ai);
  await say(env, { text: '@pinhvi_zayavky_bot скільки заявок?', from: { id: 999, first_name: 'Хтось' } });
  assert.equal(lastText(), TEXTS.denied);
  await say(env, { text: 'привіт', chatId: 999, chatType: 'private', from: { id: 999 } });
  assert.equal(lastText(), TEXTS.denied);
  await say(env, { text: '@pinhvi_zayavky_bot заявки?', chatId: '-100555', from: { id: ALLOWED } });
  assert.equal(lastText(), TEXTS.denied);
  assert.equal(ai.calls.length, 0);
});

test('особисті від дозволеної людини — відповідь без @згадки', async () => {
  fetchMock = mockFetch();
  const ai = makeAI([openai('Чекають двоє.')]);
  const env = botEnv(ai);
  await say(env, { text: 'хто чекає дзвінка', chatId: ALLOWED, chatType: 'private' });
  assert.equal(lastText(), 'Чекають двоє.');
});

test('/myid — для всіх (щоб налаштувати доступ), /help — коротко з прикладами', async () => {
  fetchMock = mockFetch();
  const env = botEnv(makeAI());
  await say(env, { text: '/myid', chatId: 999, chatType: 'private', from: { id: 999 } });
  assert.equal(lastText(), 'Ваш Telegram ID: 999');
  await say(env, { text: '/myid@pinhvi_zayavky_bot', from: { id: 555 } });
  assert.equal(lastText(), 'Ваш Telegram ID: 555');
  await say(env, { text: '/help@pinhvi_zayavky_bot' });
  const help = lastText();
  assert.match(help, /В особистих повідомленнях просто пишіть або надсилайте голосові\./);
  assert.match(help, /У групі натисніть \/ask і напишіть запитання у відповідь або натисніть «Відповісти» на моє повідомлення\./);
  assert.doesNotMatch(help, /@|згад/); // @згадки в групі не доходять — про них не пишемо
  assert.equal(help.split('\n').filter((l) => l.startsWith('• ')).length, 5);
  assert.doesNotMatch(help.replace('/ask', ''), /[A-Za-z]/); // без англійських слів
  // команди інших ботів не наші
  const before = sent().length;
  await say(env, { text: '/help@other_bot' });
  assert.equal(sent().length, before);
  assert.equal(env.AI.calls.length, 0);
});

test('/ask з меню без тексту — просимо написати у відповідь (force_reply), відповідь на підказку — запитання', async () => {
  fetchMock = mockFetch();
  const ai = makeAI([openai('За тиждень 7 заявок.'), openai('Чекають двоє.')]);
  const env = botEnv(ai);

  await say(env, { text: '/ask' });
  assert.equal(ai.calls.length, 0);
  const prompt = sent().at(-1).payload;
  assert.equal(prompt.text, TEXTS.askPrompt);
  assert.deepEqual(prompt.reply_markup, { force_reply: true, selective: true, input_field_placeholder: 'Ваше запитання' });
  assert.equal(prompt.reply_parameters.message_id, 500);

  // Reply на підказку — нове запитання; текст підказки моделі як контекст не йде
  await say(env, { text: 'скільки заявок цього тижня?', replyTo: { message_id: 601, from: BOT, text: TEXTS.askPrompt } });
  assert.equal(lastText(), 'За тиждень 7 заявок.');
  assert.deepEqual(ai.calls[0].input.messages.slice(1), [{ role: 'user', content: 'скільки заявок цього тижня?' }]);

  // /ask із текстом одразу (і з @ім'ям бота, як вставляє Telegram у групі з кількома ботами)
  await say(env, { text: '/ask@pinhvi_zayavky_bot хто чекає дзвінка?' });
  assert.equal(lastText(), 'Чекають двоє.');
  assert.deepEqual(ai.calls[1].input.messages.at(-1), { role: 'user', content: 'хто чекає дзвінка?' });
});

/* ---------- AI, функції, телефони ---------- */

test('функції повертають готові дані; телефони — лише якщо про них прямо питають', async () => {
  fetchMock = mockFetch();
  const now = Date.now();
  const ask = () => [
    openai('', [{ name: 'list_leads', args: { from: kyivIsoDate(now - 86400000), to: kyivIsoDate(now + 86400000), with_phones: true } }]),
    (model, input) => openai(`ok: ${input.messages.at(-1).content}`),
  ];
  const ai = makeAI([...ask(), ...ask()]);
  const env = botEnv(ai);
  addLead(env, { at: now - 3600000 });

  await say(env, { text: '@pinhvi_zayavky_bot хто писав сьогодні?' });
  const toolMsg = ai.calls[1].input.messages.at(-1);
  assert.equal(toolMsg.role, 'tool');
  const result = JSON.parse(toolMsg.content);
  assert.equal(result.leads[0].name, 'Тетяна Коваль');
  assert.equal(result.leads[0].phone, undefined);
  assert.match(result.note, /прямо питають/);
  // аргументи функції повертаються моделі рядком JSON (інакше Gemma відмовляє)
  assert.equal(typeof ai.calls[1].input.messages.at(-2).tool_calls[0].function.arguments, 'string');

  await say(env, { text: '@pinhvi_zayavky_bot дай номер телефону Тетяни' });
  const withPhone = JSON.parse(ai.calls[3].input.messages.at(-1).content);
  assert.equal(withPhone.leads[0].phone, '+380931110010');

  // модель отримує поточну дату за Києвом і готові межі періодів
  assert.match(ai.calls[0].input.messages[0].content, /Зараз: .+ \(Київ\)\. Сьогодні \d{4}-\d\d-\d\d/);
});

test('модель Gemma 4 за замовчуванням, роздуми вимкнено; AI_MODEL замінює модель', async () => {
  fetchMock = mockFetch();
  const ai = makeAI([openai('a'), openai('b')]);
  const env = botEnv(ai);
  await say(env, { text: '@pinhvi_zayavky_bot привіт' });
  assert.equal(ai.calls[0].model, '@cf/google/gemma-4-26b-a4b-it');
  assert.deepEqual(ai.calls[0].input.chat_template_kwargs, { enable_thinking: false });
  assert.ok(ai.calls[0].input.max_tokens <= 400);
  env.AI_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
  await say(env, { text: '@pinhvi_zayavky_bot привіт' });
  assert.equal(ai.calls[1].model, '@cf/meta/llama-3.3-70b-instruct-fp8-fast');
  assert.equal(ai.calls[1].input.chat_template_kwargs, undefined);
});

test('«традиційний» формат відповіді Workers AI теж працює', async () => {
  fetchMock = mockFetch();
  const ai = makeAI([
    { response: null, tool_calls: [{ name: 'waiting_for_call', arguments: {} }], usage: { prompt_tokens: 10, completion_tokens: 5 } },
    { response: 'Чекає одна людина.', usage: { prompt_tokens: 10, completion_tokens: 5 } },
  ]);
  const env = botEnv(ai);
  addLead(env);
  await say(env, { text: '@pinhvi_zayavky_bot хто чекає?' });
  assert.equal(lastText(), 'Чекає одна людина.');
  const tool = ai.calls[1].input.messages.at(-1);
  assert.equal(JSON.parse(tool.content).total, 1);
});

test('розмітку й «роздуми» прибираємо з відповіді', async () => {
  fetchMock = mockFetch();
  const env = botEnv(makeAI([openai('<think>hmm</think>**Чотири** заявки\n\n\n\nусе')]));
  await say(env, { text: '@pinhvi_zayavky_bot скільки?' });
  assert.equal(lastText(), 'Чотири заявки\n\nусе');
});

/* ---------- ліміти ---------- */

test(`не більше ${MAX_QUESTIONS_PER_DAY} запитань на людину на добу`, async () => {
  fetchMock = mockFetch();
  const ai = makeAI(Array.from({ length: 30 }, () => openai('ok')));
  const env = botEnv(ai);
  for (let i = 0; i < MAX_QUESTIONS_PER_DAY; i++) await say(env, { text: '@pinhvi_zayavky_bot питання' });
  assert.equal(ai.calls.length, MAX_QUESTIONS_PER_DAY);
  await say(env, { text: '@pinhvi_zayavky_bot ще одне' });
  assert.equal(ai.calls.length, MAX_QUESTIONS_PER_DAY);
  assert.equal(lastText(), TEXTS.tooMany);
  // інша людина — свій ліміт
  await say(env, { text: '@pinhvi_zayavky_bot питання', from: { id: 8 } });
  assert.equal(ai.calls.length, MAX_QUESTIONS_PER_DAY + 1);
});

test('вичерпано безкоштовний ліміт Workers AI — «втомився», далі AI не викликаємо', async () => {
  fetchMock = mockFetch();
  const ai = makeAI([new Error('AiError: 4006: you have used up your daily free allocation of 10,000 neurons')]);
  const env = botEnv(ai);
  await say(env, { text: '@pinhvi_zayavky_bot скільки заявок?' });
  assert.equal(lastText(), 'На сьогодні я вже втомився 🐧 Спробуйте завтра');
  await say(env, { text: '@pinhvi_zayavky_bot а зараз?' });
  assert.equal(ai.calls.length, 1);
  assert.equal(lastText(), TEXTS.tired);
});

test('власний денний запас нейронів вичерпано — «втомився» без виклику AI; кнопки працюють', async () => {
  fetchMock = mockFetch();
  const ai = makeAI();
  const env = botEnv(ai, { AI_DAILY_NEURON_BUDGET: '100' });
  env.DB.sqlite.prepare('INSERT INTO ai_usage (day, neurons, calls) VALUES (?, 150, 5)')
    .run(new Date().toISOString().slice(0, 10));
  await say(env, { text: '@pinhvi_zayavky_bot скільки заявок?' });
  assert.equal(lastText(), TEXTS.tired);
  assert.equal(ai.calls.length, 0);
});

test('нейрони рахуються з usage.neurons; інша помилка AI — людяне повідомлення', async () => {
  fetchMock = mockFetch();
  const ai = makeAI([openai('ok', [], { prompt_tokens: 100, completion_tokens: 10, neurons: 12.5 }), new Error('AiError: 3040: Capacity')]);
  const env = botEnv(ai);
  await say(env, { text: '@pinhvi_zayavky_bot раз' });
  assert.equal(env.DB.sqlite.prepare('SELECT neurons FROM ai_usage').get().neurons, 12.5);
  await say(env, { text: '@pinhvi_zayavky_bot два' });
  assert.equal(lastText(), TEXTS.failed);
});

test('тексти запитань і відповідей не зберігаються в базі й не пишуться в логи', async () => {
  fetchMock = mockFetch();
  const env = botEnv(makeAI([openai('СЕКРЕТНА-ВІДПОВІДЬ')]));
  const logs = [];
  const orig = { log: console.log, warn: console.warn, error: console.error };
  for (const k of Object.keys(orig)) console[k] = (...a) => logs.push(a.join(' '));
  try {
    await say(env, { text: '@pinhvi_zayavky_bot СЕКРЕТНЕ-ЗАПИТАННЯ' });
  } finally {
    Object.assign(console, orig);
  }
  assert.equal(lastText(), 'СЕКРЕТНА-ВІДПОВІДЬ');
  assert.ok(logs.some((l) => l.startsWith('bot_answer')));
  assert.ok(!logs.some((l) => /СЕКРЕТН/.test(l)));
  const db = env.DB.sqlite;
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) {
    const rows = JSON.stringify(db.prepare(`SELECT * FROM ${name}`).all());
    assert.doesNotMatch(rows, /СЕКРЕТН/, name);
  }
  assert.deepEqual(db.prepare('SELECT user_id, questions FROM bot_usage').all().map((r) => ({ ...r })), [{ user_id: ALLOWED, questions: 1 }]);
});

/* ---------- голосові ---------- */

function voiceFetch() {
  return mockFetch({
    telegramReply: (method) => (method === 'getFile'
      ? Response.json({ ok: true, result: { file_id: 'v1', file_path: 'voice/file_1.oga' } }) : null),
    siteReply: (url) => {
      assert.equal(url, 'https://api.telegram.org/file/bot123:test/voice/file_1.oga');
      return new Response(new Uint8Array([79, 103, 103, 83, 1, 2, 3]));
    },
  });
}

test('голосове: розпізнаємо Whisper і відповідаємо як на текст', async () => {
  fetchMock = voiceFetch();
  const ai = makeAI([{ text: 'скільки заявок за листопад' }, openai('За листопад 4 записались.')]);
  const env = botEnv(ai);
  await say(env, { voice: { file_id: 'v1', duration: 5, file_size: 7 }, chatId: ALLOWED, chatType: 'private' });
  assert.equal(ai.calls[0].model, '@cf/openai/whisper-large-v3-turbo');
  assert.equal(ai.calls[0].input.audio, Buffer.from([79, 103, 103, 83, 1, 2, 3]).toString('base64'));
  assert.equal(ai.calls[0].input.language, 'uk');
  assert.deepEqual(ai.calls[1].input.messages.at(-1), { role: 'user', content: 'скільки заявок за листопад' });
  assert.equal(lastText(), '🎙 «скільки заявок за листопад»\n\nЗа листопад 4 записались.');
});

test('голосове довше за хвилину — просимо коротше, нічого не завантажуємо', async () => {
  fetchMock = mockFetch();
  const ai = makeAI();
  const env = botEnv(ai);
  await say(env, { voice: { file_id: 'v1', duration: 61 }, chatId: ALLOWED, chatType: 'private' });
  assert.equal(lastText(), TEXTS.voiceTooLong);
  assert.equal(ai.calls.length, 0);
  assert.equal(fetchMock.calls.filter((c) => c.method === 'getFile').length, 0);
});

test('голосове в групі — лише як Reply на повідомлення бота', async () => {
  fetchMock = voiceFetch();
  const ai = makeAI([{ text: 'хто чекає' }, openai('Ніхто.')]);
  const env = botEnv(ai);
  await say(env, { voice: { file_id: 'v1', duration: 3 } });
  assert.equal(ai.calls.length, 0);
  await say(env, { voice: { file_id: 'v1', duration: 3 }, replyTo: { message_id: 9, from: BOT, text: 'Доброго ранку!' } });
  assert.equal(lastText(), '🎙 «хто чекає»\n\nНіхто.');
});

test('нерозбірливе голосове — просимо повторити', async () => {
  fetchMock = voiceFetch();
  const env = botEnv(makeAI([{ text: '  ' }]));
  await say(env, { voice: { file_id: 'v1', duration: 3 }, chatId: ALLOWED, chatType: 'private' });
  assert.equal(lastText(), TEXTS.voiceUnclear);
});

/* ---------- старе не зламалось ---------- */

test('кнопки CRM працюють поруч із помічником', async () => {
  fetchMock = mockFetch();
  const env = botEnv(makeAI());
  addLead(env, { at: kyivToUtc(2026, 12, 4, 10, 0) });
  const update = {
    update_id: 9,
    callback_query: {
      id: 'cb', from: { id: 7, first_name: 'Олена' }, data: 'st:1:called',
      message: { message_id: 101, chat: { id: Number(CHAT_ID), type: 'supergroup' } },
    },
  };
  const res = await worker.fetch(webhookRequest(update), env);
  assert.equal(res.status, 200);
  assert.equal(env.DB.sqlite.prepare('SELECT status FROM leads WHERE id = 1').get().status, 'called');
  assert.equal(env.AI.calls.length, 0);
});

test('webhook з повідомленням без секрету — 403, бот не відповідає', async () => {
  fetchMock = mockFetch();
  const env = botEnv(makeAI());
  const res = await worker.fetch(webhookRequest(messageUpdate({ text: 'привіт', chatType: 'private', chatId: ALLOWED }), 'wrong'), env);
  assert.equal(res.status, 403);
  assert.equal(sent().length, 0);
});

test('з ctx.waitUntil Telegram одразу отримує 200, відповідь іде у фоні', async () => {
  fetchMock = mockFetch();
  const env = botEnv(makeAI([openai('фон')]));
  const pending = [];
  const res = await worker.fetch(
    webhookRequest(messageUpdate({ text: 'привіт', chatType: 'private', chatId: ALLOWED })), env,
    { waitUntil: (p) => pending.push(p) },
  );
  assert.equal(res.status, 200);
  assert.equal(pending.length, 1);
  await Promise.all(pending);
  assert.equal(lastText(), 'фон');
});
