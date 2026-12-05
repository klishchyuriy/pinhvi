/**
 * Стенд для порівняння моделей: лише для `wrangler dev` (див. README.md поруч), ніколи не деплоїться.
 * База — локальна, з вигаданими заявками; AI — справжній Workers AI (витрачає безкоштовні нейрони).
 *   POST /seed                         — записати вигадані дані
 *   POST /ask {model, question, context?} — відповідь помічника + виклики функцій і витрата
 *   POST /stt {model, audio_base64}    — розпізнати голосове
 *   POST /raw {model, input}           — сирий виклик моделі (для налагодження формату)
 *   POST /brief {now?}                 — текст ранкового брифу (без AI, без надсилання)
 *   POST /advice {model?, body}        — порада для щотижневого звіту
 */

import { ask } from '../../src/assistant.js';
import { buildBrief } from '../../src/brief.js';
import { weeklyAdvice } from '../../src/report.js';
import { kyivToUtc } from '../../src/kyiv-time.js';
import { FAKE_NOW, seed } from './fake-data.js';

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    try {
      if (pathname === '/seed') return Response.json({ ok: true, leads: await seed(env.DB) });
      if (pathname === '/ask') {
        const { model, question, context, now } = await request.json();
        const started = Date.now();
        const out = await ask(env, { model, question, context, now: now || FAKE_NOW });
        return Response.json({ ok: true, ms: Date.now() - started, ...out });
      }
      if (pathname === '/brief') {
        const { now } = await request.json().catch(() => ({}));
        return Response.json({ ok: true, text: await buildBrief(env, now || kyivToUtc(2026, 12, 4, 8, 0)) });
      }
      if (pathname === '/advice') {
        const { model, body } = await request.json();
        const advice = await weeklyAdvice({ ...env, ...(model ? { AI_MODEL: model } : {}) }, body, Date.now());
        return Response.json({ ok: true, advice });
      }
      if (pathname === '/raw') {
        const { model, input } = await request.json();
        return Response.json({ ok: true, raw: await env.AI.run(model, input) });
      }
      if (pathname === '/stt') {
        const { model, audio_base64: audio } = await request.json();
        const started = Date.now();
        const res = await env.AI.run(model, { audio, language: 'uk' });
        return Response.json({ ok: true, ms: Date.now() - started, text: res.text, raw: res });
      }
      return new Response('not found', { status: 404 });
    } catch (e) {
      return Response.json({ ok: false, error: String((e && e.stack) || e) }, { status: 500 });
    }
  },
};
