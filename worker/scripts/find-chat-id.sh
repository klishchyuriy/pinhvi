#!/bin/bash
# Показує chat_id груп, де бот бачив повідомлення.
# Токен вводиться з клавіатури (не видно на екрані, не потрапляє в історію команд чи в аргументи процесів).
#
# Перед запуском напишіть у групі «Заявки Пінгві»:  /start@pinhvi_zayavky_bot
set -euo pipefail

read -rsp "Токен бота (символи не відображатимуться): " TELEGRAM_BOT_TOKEN
echo
export TELEGRAM_BOT_TOKEN

node --input-type=module -e '
const token = process.env.TELEGRAM_BOT_TOKEN.trim();
const res = await fetch(`https://api.telegram.org/bot${token}/getUpdates?allowed_updates=${encodeURIComponent(JSON.stringify(["message","my_chat_member"]))}`);
const body = await res.json().catch(() => null);
if (!body || !body.ok) {
  console.error("Telegram відповів помилкою:", body && body.description || res.status);
  console.error("Перевірте токен. Якщо бачите «Conflict: can`t use getUpdates method while webhook is active» — у бота налаштований webhook.");
  process.exit(1);
}
const chats = new Map();
for (const u of body.result) {
  const m = u.message || u.my_chat_member;
  if (!m || !m.chat || m.chat.type === "private") continue;
  chats.set(m.chat.id, m.chat);
  if (m.migrate_to_chat_id) chats.set(m.migrate_to_chat_id, { ...m.chat, id: m.migrate_to_chat_id, type: "supergroup (нова)" });
}
if (!chats.size) {
  console.log("Груп не знайдено. Напишіть у групі /start@pinhvi_zayavky_bot і запустіть скрипт ще раз.");
  process.exit(0);
}
console.log("Знайдені групи:");
for (const c of chats.values()) console.log(`  ${c.title}  →  chat_id: ${c.id}  (${c.type})`);
'
