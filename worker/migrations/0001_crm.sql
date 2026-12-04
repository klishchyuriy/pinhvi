-- Міні-CRM заявок «Пінгві»: заявки, історія статусів і перевірки сайту.
-- Усі часи — мілісекунди від 1970-01-01 UTC (Date.now()).

-- Заявки з форми «Запис на екскурсію».
-- parent / phone / child / comment — персональні дані: через 12 місяців стають NULL (pii_deleted_at).
CREATE TABLE leads (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at      INTEGER NOT NULL,
  parent          TEXT,
  phone           TEXT,
  child           TEXT,
  group_name      TEXT,
  time_pref       TEXT,
  comment         TEXT,
  chat_id         TEXT,               -- куди надіслано повідомлення в Telegram
  message_id      INTEGER,            -- id повідомлення (для оновлення статусу)
  status          TEXT,               -- NULL (нова) | called | excursion | enrolled | refused
  status_by       TEXT,               -- хто натиснув (ім’я в Telegram)
  status_at       INTEGER,
  max_stage       INTEGER NOT NULL DEFAULT 0,  -- найдальший етап: 0 нова, 1 зв’язались, 2 екскурсія, 3 записались
  remind_due_at   INTEGER,            -- коли нагадати, якщо досі нова
  reminded_at     INTEGER,
  pii_deleted_at  INTEGER
);
CREATE INDEX leads_created_at ON leads (created_at);
CREATE INDEX leads_remind ON leads (remind_due_at) WHERE status IS NULL AND reminded_at IS NULL;

-- Історія натискань кнопок.
CREATE TABLE lead_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id    INTEGER NOT NULL REFERENCES leads (id),
  status     TEXT NOT NULL,
  by_name    TEXT,
  by_user_id INTEGER,
  at         INTEGER NOT NULL
);
CREATE INDEX lead_events_lead ON lead_events (lead_id, at);

-- Перевірки сайту раз на 10 хвилин (зберігаються 90 днів).
CREATE TABLE site_checks (
  at     INTEGER NOT NULL,
  ok     INTEGER NOT NULL,
  status INTEGER,          -- HTTP-код, NULL якщо не відповів
  ms     INTEGER,
  error  TEXT
);
CREATE INDEX site_checks_at ON site_checks (at);

-- Збої: сайт не відкривався 2 перевірки поспіль або довше.
CREATE TABLE site_incidents (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at INTEGER NOT NULL,   -- час першої невдалої перевірки
  ended_at   INTEGER,            -- NULL, поки сайт не запрацював
  alerted    INTEGER NOT NULL DEFAULT 0  -- 1, коли в групу пішло «⚠️ Сайт не відкривається»
);
CREATE INDEX site_incidents_started ON site_incidents (started_at);
