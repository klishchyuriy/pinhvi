#!/bin/bash
# Вмикає кнопки статусів під заявками й AI-помічника:
#   1) генерує випадковий секрет і зберігає його у Worker як TELEGRAM_WEBHOOK_SECRET;
#   2) просить Telegram надсилати на /telegram/webhook із цим секретом натискання кнопок (callback_query)
#      і повідомлення, звернені до бота (message; privacy mode лишається: у групі це лише @згадки,
#      команди й відповіді на повідомлення бота).
# Запускати після `npx wrangler deploy`. Токен бота вводиться з клавіатури: його не видно на екрані,
# він не потрапляє в історію команд і в аргументи процесів. Секрет ніде не виводиться.
#
#   worker/scripts/set-webhook.sh            — увімкнути (можна повторювати: секрет оновиться)
#   worker/scripts/set-webhook.sh --info     — подивитися стан webhook
#   worker/scripts/set-webhook.sh --delete   — вимкнути (наприклад, щоб спрацював find-chat-id.sh)
set -euo pipefail
cd "$(dirname "$0")/.."

MODE="${1:-set}"
WEBHOOK_URL="${WEBHOOK_URL:-https://pinhvi-zayavky.pinhvi.workers.dev/telegram/webhook}"

read -rsp "Токен бота (символи не відображатимуться): " TELEGRAM_BOT_TOKEN
echo
export TELEGRAM_BOT_TOKEN WEBHOOK_URL MODE

if [ "$MODE" = "set" ]; then
  WEBHOOK_SECRET="$(openssl rand -hex 32)"
  echo "Зберігаю секрет у Worker…"
  printf '%s' "$WEBHOOK_SECRET" | npx --yes wrangler@4 secret put TELEGRAM_WEBHOOK_SECRET
  export WEBHOOK_SECRET
fi

node --input-type=module -e '
const token = process.env.TELEGRAM_BOT_TOKEN.trim();
const call = async (method, payload = {}) => {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => null);
  if (!body || !body.ok) {
    console.error(`Telegram відповів помилкою (${method}):`, (body && body.description) || res.status);
    process.exit(1);
  }
  return body.result;
};

const mode = process.env.MODE;
if (mode === "set") {
  await call("setWebhook", {
    url: process.env.WEBHOOK_URL,
    secret_token: process.env.WEBHOOK_SECRET,
    allowed_updates: ["callback_query", "message"],
    drop_pending_updates: true,
    max_connections: 10,
  });
  console.log("✅ Webhook увімкнено: кнопки під заявками й AI-помічник працюють.");
} else if (mode === "--delete") {
  await call("deleteWebhook", { drop_pending_updates: true });
  console.log("Webhook вимкнено: кнопки не працюватимуть, доки не запустите скрипт без --delete.");
} else if (mode !== "--info") {
  console.error("Невідомий параметр. Можна: без параметрів, --info або --delete.");
  process.exit(1);
}

const info = await call("getWebhookInfo");
console.log("Адреса:", info.url || "(не задано)");
console.log("Події:", (info.allowed_updates || []).join(", ") || "усі");
console.log("Черга:", info.pending_update_count);
if (info.last_error_date) {
  console.log("Остання помилка:", new Date(info.last_error_date * 1000).toLocaleString("uk-UA", { timeZone: "Europe/Kyiv" }), "—", info.last_error_message);
}
'
