# Щотижневий звіт «🐧 Тиждень у Пінгві»

Щопонеділка о 9:00 за Києвом GitHub Actions (`.github/workflows/weekly-report.yml`) запускає
`report.py`, і в Telegram-групу «Заявки Пінгві» приходить приблизно таке:

```
🐧 Тиждень у Пінгві (30 листопада – 6 грудня)
📝 Заявок: 6 → зателефонували 6 → екскурсій 3 → записались 2 🎉
👀 Google: 340 показів (↑ 13%), 27 переходів (↑ 42%)
Найчастіше шукали: «садочок теремки», «приватний садок пінгві», «садок park land»
✅ Сайт працює без збоїв
```

## Що в звіті

- **Заявки** за минулий тиждень (Пн–Нд за Києвом): скільки прийшло і скільки з них дійшли до кожного
  етапу. «Зателефонували» — усі, з ким зв’язались (відмова теж рахується). «Екскурсій» — ті, кому
  призначили екскурсію або хто вже записався. Якщо є — «Ще чекають дзвінка» і «Відмовились».
  Дані бере з Worker (`GET /report/summary`): лише числа, без імен і телефонів.
- **Google Search Console** (`sc-domain:pinhvi.com.ua`) за той самий тиждень: покази, переходи,
  ↑/↓ порівняно з попереднім тижнем і до 5 найчастіших запитів (за показами). Google віддає останні
  дні із затримкою, тому неділя може бути трохи неповною. Якщо даних ще немає (новий сайт), немає
  доступу чи Google не відповів — у звіті простий рядок про це, скрипт не падає.
- **Сайт**: чи були збої за тиждень (Worker перевіряє сайт раз на 10 хвилин) і перевірка «зараз»:
  pinhvi.com.ua відкривається, форма на сторінці, Worker форми відповідає на перевірочний запит
  (`OPTIONS`, заявка не створюється).

Текст надсилається через Worker (`POST /report/send`), тож токен бота є лише в Cloudflare.
Якщо надіслати не вдалося, запуск у GitHub завершиться помилкою, і GitHub надішле лист власнику репозиторію.

## Ручний запуск

GitHub → Actions → «Щотижневий звіт» → Run workflow. Галочка «Лише показати текст» — звіт з’явиться
в лозі запуску, а в групу нічого не піде. Розклад і кнопка працюють лише для файлу workflow у `main`.
GitHub може запустити розклад на кілька хвилин пізніше 9:00; у репозиторіях без жодних змін 60 днів
розклад вимикається (тоді його вмикають кнопкою на сторінці workflow).

Локально (ключі — з файлів у `~/.config/pinhvi/`, див. нижче):

```bash
python3 -m venv scripts/report/.venv
scripts/report/.venv/bin/pip install -r scripts/report/requirements.txt
REPORT_TOKEN="$(cat ~/.config/pinhvi/report-token)" GSC_KEY_FILE=~/.config/pinhvi/gsc-key.json \
  scripts/report/.venv/bin/python scripts/report/report.py --dry-run
```

`--dry-run` лише друкує текст; без нього звіт піде в групу. `--now 2026-12-07T09:00` — звіт так,
ніби зараз цей момент (за Києвом). Тести: `python -m unittest discover -s scripts/report`.

## Секрети GitHub

Settings → Secrets and variables → Actions:

| Секрет | Що це |
|---|---|
| `REPORT_TOKEN` | той самий ключ, що й у Worker (див. `worker/README.md`, «Перший запуск», крок 4) |
| `GSC_SERVICE_ACCOUNT_JSON` | увесь вміст JSON-ключа сервісного акаунта Google |

Необов’язкові змінні оточення: `WORKER_URL`, `SITE_URL`, `GSC_PROPERTY` (типові значення — у `report.py`).

## Доступ до Google Search Console (один раз)

Сервісний акаунт — це окремий «робот»-користувач Google, якому дають доступ лише на читання статистики.

1. Відкрийте [console.cloud.google.com](https://console.cloud.google.com) під своїм акаунтом Google.
   Угорі — список проєктів → **New project**, назва `pinhvi-report` → **Create**. Переконайтеся,
   що вгорі вибрано саме цей проєкт.
2. Меню ☰ → **APIs & Services** → **Library** → знайдіть **Google Search Console API** → **Enable**.
3. Меню ☰ → **IAM & Admin** → **Service Accounts** → **Create service account**.
   Назва `pinhvi-report` → **Create and continue**. Ролі не потрібні → **Continue** → **Done**.
4. Відкрийте створений акаунт і скопіюйте його email (вигляду `pinhvi-report@….iam.gserviceaccount.com`).
5. У ньому вкладка **Keys** → **Add key** → **Create new key** → **JSON** → **Create**.
   Завантажиться файл із ключем: це пароль робота, нікому його не надсилайте й не кладіть у репозиторій.
   (Якщо Google пише, що створення ключів заборонене політикою організації — під особистим акаунтом
   Gmail такого обмеження немає.)
6. Перенесіть ключ і закрийте доступ до нього іншим (замініть шлях до завантаженого файлу):
   ```bash
   mkdir -p ~/.config/pinhvi && chmod 700 ~/.config/pinhvi
   mv ~/Downloads/pinhvi-report-*.json ~/.config/pinhvi/gsc-key.json
   chmod 600 ~/.config/pinhvi/gsc-key.json
   ```
7. [search.google.com/search-console](https://search.google.com/search-console) → ресурс
   `pinhvi.com.ua` (тип «Домен») → **Налаштування** → **Користувачі й дозволи** → **Додати користувача**.
   Email — з кроку 4, дозвіл — **Обмежений** (лише перегляд) → **Додати**.
8. Покладіть ключ у GitHub Secrets (вміст файлу не з’являється на екрані):
   ```bash
   gh secret set GSC_SERVICE_ACCOUNT_JSON < ~/.config/pinhvi/gsc-key.json
   ```

Новому сайту Google збирає статистику кілька днів чи тижнів — до того звіт пише «даних поки немає».
