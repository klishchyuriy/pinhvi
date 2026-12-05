-- AI-помічник у Telegram, ранковий бриф і статистика Google для бота.
-- Тексти запитань і відповідей НЕ зберігаються: лише лічильники.

-- Скільки запитань поставила людина за київську добу (ліміт на людину).
CREATE TABLE bot_usage (
  day       TEXT NOT NULL,      -- «2026-12-04» за Києвом
  user_id   INTEGER NOT NULL,   -- Telegram user id
  questions INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, user_id)
);

-- Оцінка витрачених нейронів Workers AI за добу UTC (безкоштовний ліміт обнуляється о 00:00 UTC).
CREATE TABLE ai_usage (
  day     TEXT PRIMARY KEY,     -- «2026-12-04» за UTC
  neurons REAL NOT NULL DEFAULT 0,
  calls   INTEGER NOT NULL DEFAULT 0
);

-- Щоденні задачі, які мають виконатися один раз (ранковий бриф тощо).
CREATE TABLE daily_jobs (
  job     TEXT NOT NULL,        -- «morning_brief»
  day     TEXT NOT NULL,        -- київська дата
  done_at INTEGER NOT NULL,
  PRIMARY KEY (job, day)
);

-- Тижнева статистика Google Search Console (зберігає щотижневий звіт через POST /report/gsc).
CREATE TABLE gsc_weekly (
  week_start  TEXT PRIMARY KEY, -- понеділок, «2026-11-30»
  clicks      INTEGER NOT NULL,
  impressions INTEGER NOT NULL,
  queries     TEXT,             -- JSON-масив найчастіших запитів
  updated_at  INTEGER NOT NULL
);
