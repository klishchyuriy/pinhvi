/**
 * AI-помічник у Telegram для директорки й адміністратора (батьки цього бота не бачать).
 *
 * Коли бот відповідає:
 *   - у групі «Заявки Пінгві» — на команду /ask (з текстом або без: тоді просить написати запитання
 *     у відповідь) і на Reply на його повідомлення (Reply на заявку, нагадування чи повідомлення про сайт —
 *     це розмова людей, не до бота). Privacy mode увімкнено: звичайні повідомлення й навіть @згадки
 *     Telegram боту не надсилає (код @згадки підтримує, але на практиці вони не доходять);
 *   - в особистих повідомленнях — завжди.
 * Меню команд (/ask, /help) задає scripts/set-webhook.sh (setMyCommands).
 * Відповідає лише людям з ALLOWED_USER_IDS (секрет, id через кому) і лише в нашій групі чи в особистих;
 * решті — «Вибачте, це службовий бот садочка». /myid працює для всіх, щоб дізнатися свій id.
 *
 * Тексти запитань і відповідей ніде не зберігаються й не пишуться в логи: лише лічильники (usage.js).
 * Команди — у COMMANDS: нові (етапи 3–4) додаються туди ж.
 */

import { tg } from './telegram.js';
import { ask } from './assistant.js';
import {
  transcribe, AiLimitError, DEFAULT_MODEL, DEFAULT_STT_MODEL, STT_NEURONS_PER_MINUTE,
} from './ai.js';
import {
  takeQuestion, aiBudgetLeft, addNeurons, markBudgetExhausted, MAX_QUESTIONS_PER_DAY,
} from './usage.js';
import { REMINDER_TEXT } from './message.js';
import { SITE_DOWN_TEXT } from './monitor.js';

export const MAX_VOICE_SECONDS = 60;
const MAX_VOICE_BYTES = 2 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 15000;

export const TEXTS = {
  denied: 'Вибачте, це службовий бот садочка.',
  tired: 'На сьогодні я вже втомився 🐧 Спробуйте завтра',
  tooMany: `На сьогодні ви вже поставили ${MAX_QUESTIONS_PER_DAY} запитань — більше я не встигну 🐧 Продовжимо завтра.`,
  voiceTooLong: 'Голосове задовге 🙈 Надішліть, будь ласка, коротше — до 1 хвилини.',
  voiceUnclear: 'Не вдалося розібрати голосове. Спробуйте ще раз або напишіть текстом.',
  failed: 'Щось пішло не так, і я не зміг відповісти. Спробуйте, будь ласка, за хвилину.',
  empty: 'Не знайшов, що відповісти. Спробуйте запитати інакше.',
  askPrompt: 'Напишіть запитання у відповідь на це повідомлення 🐧\nНаприклад: «скільки заявок цього тижня?»',
};

/** Після /ask без тексту: Telegram одразу відкриває людині відповідь на це повідомлення. */
const ASK_MARKUP = { force_reply: true, selective: true, input_field_placeholder: 'Ваше запитання' };

export function helpText() {
  return [
    '🐧 Я помічник садочка «Пінгві». Розповідаю про заявки з сайту й про те, що шукають у Гуглі.',
    '',
    'В особистих повідомленнях просто пишіть або надсилайте голосові.',
    'У групі натисніть /ask і напишіть запитання у відповідь або натисніть «Відповісти» на моє повідомлення.',
    'Голосові — до 1 хвилини. Щобудня о 8:00 надсилаю ранковий підсумок.',
    '',
    'Наприклад:',
    '• скільки заявок за листопад?',
    '• хто ще чекає дзвінка?',
    '• порівняй цей тиждень з минулим',
    '• хто писав учора?',
    '• що шукали в Гуглі минулого тижня?',
  ].join('\n');
}

/** Повідомлення бота, які належать CRM (заявки, нагадування, сайт): Reply на них — розмова людей. */
const CRM_PREFIXES = ['🐧 Нова заявка', '🐧 Заявка на екскурсію', REMINDER_TEXT.split('\n')[0], SITE_DOWN_TEXT.split('\n')[0], '✅ Сайт знову працює'];

/** Підказки бота: Reply на них — це нове запитання, їхній текст моделі як контекст не потрібен. */
const NO_CONTEXT_PREFIXES = [TEXTS.askPrompt.split('\n')[0], helpText().split('\n')[0]];

export function isCrmMessage(m) {
  if (!m) return false;
  if (m.reply_markup && m.reply_markup.inline_keyboard) return true;
  const text = m.text || '';
  return CRM_PREFIXES.some((p) => text.startsWith(p));
}

export function allowedUserIds(env) {
  return new Set(String(env.ALLOWED_USER_IDS || '').split(/[\s,;]+/).filter(Boolean).map(Number));
}

function identity(env) {
  return {
    id: Number(String(env.TELEGRAM_BOT_TOKEN || '').split(':')[0]) || null,
    username: String(env.BOT_USERNAME || '').trim().replace(/^@/, ''),
  };
}

function textOf(msg) {
  return { text: msg.text || msg.caption || '', entities: msg.entities || msg.caption_entities || [] };
}

/** «/help@pinhvi_zayavky_bot решта» → { name: 'help', rest: 'решта' }; чужа команда → { foreign: true }. */
export function parseCommand(text, entities, me) {
  const e = entities.find((x) => x.type === 'bot_command' && x.offset === 0);
  if (!e) return null;
  const [name, target] = text.slice(1, e.length).split('@');
  if (target && target.toLowerCase() !== me.username.toLowerCase()) return { foreign: true };
  return { name: name.toLowerCase(), rest: text.slice(e.length).trim() };
}

export function mentionsMe(text, entities, me) {
  return entities.some((e) => (e.type === 'mention'
    && me.username && text.slice(e.offset, e.offset + e.length).toLowerCase() === `@${me.username.toLowerCase()}`)
    || (e.type === 'text_mention' && e.user && e.user.id === me.id));
}

function stripMentions(text, me) {
  if (!me.username) return text.trim();
  return text.replace(new RegExp(`@${me.username}\\b`, 'gi'), ' ').replace(/\s+/g, ' ').trim();
}

/** Короткий опис помилки для логів (без тексту запитання). */
const errName = (e) => String((e && (e.message || e)) || 'error').slice(0, 160);

const COMMANDS = {
  start: 'help',
  help: 'help',
  myid: 'myid',
  ask: 'ask',
};

/** Повідомлення з webhook (update.message). now — Date.now(). */
export async function handleMessage(env, msg, now) {
  if (!msg || !msg.chat || !msg.from || msg.from.is_bot) return;
  const me = identity(env);
  const chat = msg.chat;
  const isPrivate = chat.type === 'private';
  const isOurGroup = String(chat.id) === String(env.TELEGRAM_CHAT_ID || '').trim();
  const where = isPrivate ? 'private' : isOurGroup ? 'group' : 'other';

  const { text, entities } = textOf(msg);
  const cmd = parseCommand(text, entities, me);
  if (cmd && cmd.foreign) return;
  const reply = msg.reply_to_message;
  const replyToMe = Boolean(reply && reply.from && me.id && reply.from.id === me.id);
  const addressed = isPrivate || Boolean(cmd) || mentionsMe(text, entities, me) || (replyToMe && !isCrmMessage(reply));
  if (!addressed) return;

  const send = (t, markup) => tg(env, 'sendMessage', {
    chat_id: chat.id,
    text: t,
    reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true },
    link_preview_options: { is_disabled: true },
    ...(markup ? { reply_markup: markup } : {}),
  });
  const action = cmd ? COMMANDS[cmd.name] || 'help' : 'ask';

  if (action === 'myid' && (isPrivate || isOurGroup)) {
    console.log('bot_myid', where);
    await send(`Ваш Telegram ID: ${msg.from.id}`);
    return;
  }
  if (!(isPrivate || isOurGroup) || !allowedUserIds(env).has(msg.from.id)) {
    console.log('bot_denied', where);
    await send(TEXTS.denied);
    return;
  }
  if (action === 'help') {
    await send(helpText());
    return;
  }

  let question = cmd ? cmd.rest : stripMentions(text, me);
  const voice = msg.voice;
  if (!question && !voice) {
    await send(TEXTS.askPrompt, ASK_MARKUP);
    return;
  }
  if (voice && (voice.duration || 0) > MAX_VOICE_SECONDS) {
    await send(TEXTS.voiceTooLong);
    return;
  }

  try {
    if (!env.AI || !(await aiBudgetLeft(env, now))) {
      await send(TEXTS.tired);
      return;
    }
    if (!(await takeQuestion(env, msg.from.id, now))) {
      await send(TEXTS.tooMany);
      return;
    }
    await tg(env, 'sendChatAction', { chat_id: chat.id, action: 'typing' });

    let heard = '';
    if (voice) {
      const bytes = await downloadVoice(env, voice);
      if (bytes === 'too_large') {
        await send(TEXTS.voiceTooLong);
        return;
      }
      if (!bytes) {
        await send(TEXTS.failed);
        return;
      }
      question = await transcribe(env, env.AI_STT_MODEL || DEFAULT_STT_MODEL, bytes);
      await addNeurons(env, now, ((voice.duration || 1) / 60) * STT_NEURONS_PER_MINUTE);
      if (!question) {
        await send(TEXTS.voiceUnclear);
        return;
      }
      heard = `🎙 «${question.length > 200 ? `${question.slice(0, 200)}…` : question}»\n\n`;
    }

    const context = replyToMe && !isCrmMessage(reply)
      && !NO_CONTEXT_PREFIXES.some((p) => (reply.text || '').startsWith(p)) ? reply.text : null;
    const model = env.AI_MODEL || DEFAULT_MODEL;
    const result = await ask(env, { question, context, now, model });
    await addNeurons(env, now, result.neurons);
    await send(heard + (result.text || TEXTS.empty));
    console.log('bot_answer', JSON.stringify({
      where, voice: Boolean(voice), tools: result.tools.map((t) => t.name), neurons: Math.round(result.neurons),
    }));
  } catch (e) {
    if (e instanceof AiLimitError) {
      console.warn('bot_ai_limit');
      await markBudgetExhausted(env, now).catch(() => {});
      await send(TEXTS.tired);
      return;
    }
    console.error('bot_error', errName(e));
    await send(TEXTS.failed);
  }
}

/** Завантажує голосове з Telegram. Повертає байти, 'too_large' або null. */
async function downloadVoice(env, voice) {
  if (voice.file_size && voice.file_size > MAX_VOICE_BYTES) return 'too_large';
  const file = await tg(env, 'getFile', { file_id: voice.file_id });
  if (!file.ok || !file.result || !file.result.file_path) return null;
  try {
    const res = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${file.result.file_path}`, {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error('voice_download_error', res.status);
      return null;
    }
    const buf = await res.arrayBuffer();
    return buf.byteLength > MAX_VOICE_BYTES ? 'too_large' : new Uint8Array(buf);
  } catch (e) {
    console.error('voice_download_error', errName(e));
    return null;
  }
}
