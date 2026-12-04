# Worker заявок «Пінгві»

Cloudflare Worker `pinhvi-zayavky` приймає форму «Запис на екскурсію» з сайту
й надсилає заявку в Telegram-групу «Заявки Пінгві» через бота @pinhvi_zayavky_bot.

- Поля: `parent` (ім’я, обов’язкове), `phone` (обов’язкове, приводиться до `+380XXXXXXXXX`),
  `child`, `group` (Молодша / Старша / Ще не знаю), `time` (Зранку / Вдень / Ввечері), `comment`.
- Захист: поле-пастка `website` (заповнене — заявка мовчки відкидається), не більше 3 запитів
  на хвилину з однієї IP-адреси (прив’язка `FORM_LIMITER`), запити приймаються лише з
  сайтів у `ALLOWED_ORIGIN` (через кому): `https://pinhvi.com.ua`, `https://www.pinhvi.com.ua`,
  `https://klishchyuriy.github.io` (CORS і перевірка заголовка `Origin`).
- Відповідь: `{"ok":true}` або `{"ok":false,"error":"…"}` з кодом 400 / 403 / 413 / 429 / 500 / 502.

## Секрети

Токен бота й chat_id групи зберігаються **лише** як секрети Worker і ніколи не потрапляють у код чи git:

```bash
cd worker
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_CHAT_ID
```

Кожна команда попросить вставити значення (воно не залишиться в історії команд).

## Як дізнатися chat_id групи

1. У групі «Заявки Пінгві» надішліть повідомлення `/start@pinhvi_zayavky_bot`.
2. Запустіть `worker/scripts/find-chat-id.sh` і вставте токен, коли попросить (його не видно на екрані).
3. Скрипт покаже `Заявки Пінгві → chat_id: -100…`. Це число (разом із мінусом) і є `TELEGRAM_CHAT_ID`.

Якщо групу колись перетворять на супергрупу, chat_id зміниться: у логах Worker з’явиться
`telegram_error … новий chat_id: …` — тоді оновіть секрет `TELEGRAM_CHAT_ID`.

## Деплой і логи

```bash
cd worker
npx wrangler login     # один раз: вхід у Cloudflare у браузері
npx wrangler deploy    # опублікувати зміни
npx wrangler tail      # дивитися логи наживо
```

## Локальна перевірка

Створіть `worker/.dev.vars` (він у `.gitignore`):

```
TELEGRAM_BOT_TOKEN=000000:fake-local-token
TELEGRAM_CHAT_ID=0
ALLOWED_ORIGIN=http://localhost:8000
```

Потім `npx wrangler dev --port 8787` і `python3 -m http.server 8000` у корені сайту.
З фейковим токеном Worker відповідає 502, а форма показує повідомлення про помилку з номером телефону.
