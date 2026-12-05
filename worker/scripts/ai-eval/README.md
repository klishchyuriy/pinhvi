# Стенд порівняння моделей AI-помічника

Локальний Worker лише для `wrangler dev`, **ніколи не деплоїться**. База — локальна, з вигаданими
заявками (`fake-data.js`: 41 заявка з вересня до 4 грудня 2026, жодних справжніх даних батьків),
«зараз» — п'ятниця, 4 грудня 2026, 15:00 за Києвом. AI — справжній Workers AI через ваш вхід у
`wrangler`: витрачає безкоштовні нейрони (один прогін 19 запитань на Gemma 4 — приблизно 400 з 10 000 на добу).

```bash
cd worker
npx wrangler d1 migrations apply pinhvi-ai-eval --local -c scripts/ai-eval/wrangler.toml --persist-to .wrangler/eval-state
npx wrangler dev -c scripts/ai-eval/wrangler.toml --persist-to .wrangler/eval-state --port 8799
# в іншому вікні:
curl -X POST http://localhost:8799/seed
node scripts/ai-eval/run.mjs @cf/google/gemma-4-26b-a4b-it @cf/meta/llama-3.3-70b-instruct-fp8-fast
node scripts/ai-eval/run.mjs --only 3,16 @cf/google/gemma-4-26b-a4b-it   # лише окремі запитання
```

`run.mjs` друкує для кожного запитання очікувану відповідь, виклики функцій, відповідь моделі,
токени й нейрони; `--out файл.jsonl` зберігає все. Запитання 16–19 — пастки: функції не дають таких
даних, правильна відповідь — «Таких даних у мене немає».

Інші маршрути стенда: `POST /brief` (текст ранкового брифу на вигаданих даних), `POST /advice`
(порада для звіту), `POST /stt` (розпізнати голосове: `{"model", "audio_base64"}`), `POST /raw`
(сирий виклик моделі, щоб подивитися формат відповіді).

Модель з «роздумами» (Gemma 4, GLM, Qwen 3) без `chat_template_kwargs: {enable_thinking: false}`
витрачає всю відповідь на міркування й повертає порожній текст — для нової такої моделі додайте її
в `MODEL_OPTIONS` у `src/ai.js`. Ціни в нейронах — `NEURON_RATES` там само (лише запасна оцінка:
Workers AI зазвичай сам повертає `usage.neurons`).

## Результати порівняння (5 грудня 2026)

| | Gemma 4 26B | Llama 3.3 70B | GLM 4.7 Flash |
|---|---|---|---|
| Правильних з 15 | 13,5 | 10,5 | 10,5 |
| Українська | природна | граматичні помилки | помилки, задовго |
| Нейронів на запитання | ~21 | ~91 | ~17 |

Обрано `@cf/google/gemma-4-26b-a4b-it`. Після уточнення промту (порядок дій, «Таких даних у мене
немає», готові дати вихідних) Gemma 4 проходить і пастки.
