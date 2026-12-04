/** Виклики Telegram Bot API. Токен — лише із секрету TELEGRAM_BOT_TOKEN. */

const TELEGRAM_TIMEOUT_MS = 10000;

/**
 * Викликає метод Bot API. Повертає { ok: true, result } або { ok: false, description }.
 * У логи йдуть лише назва методу, код і опис помилки, без тексту повідомлень.
 */
export async function tg(env, method, payload) {
  let res, body;
  try {
    res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS),
    });
    body = await res.json().catch(() => null);
  } catch (e) {
    console.error('telegram_network_error', method, String(e && e.name === 'TimeoutError' ? 'timeout' : e));
    return { ok: false, description: 'network_error' };
  }

  if (!res.ok || !body || !body.ok) {
    const description = (body && body.description) || `HTTP ${res.status}`;
    const migrate = body && body.parameters && body.parameters.migrate_to_chat_id;
    console.error('telegram_error', method, res.status, description,
      migrate ? `група стала супергрупою, новий chat_id: ${migrate}` : '');
    return { ok: false, description };
  }
  return { ok: true, result: body.result };
}

/** Простий текст у групу заявок (без HTML-розмітки). */
export function sendToGroup(env, text, extra = {}) {
  return tg(env, 'sendMessage', {
    chat_id: env.TELEGRAM_CHAT_ID,
    text,
    link_preview_options: { is_disabled: true },
    ...extra,
  });
}
