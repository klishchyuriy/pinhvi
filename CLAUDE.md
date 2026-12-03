# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Landing page for the private kindergarten «Пінгві» (Kyiv, Teremky, Park Land residential complex). All site copy is in Ukrainian; commit messages are written in Ukrainian too.

## Rules

- Always reply to the user in Ukrainian.
- Do not change the site's texts (copy, headings, labels) unless the user explicitly asks for that specific text change.
- Never push to `main`. Work on a separate branch.
- «Анімації свідомо показуються всім, prefers-reduced-motion не враховується — рішення власника сайту». Do not add `@media (prefers-reduced-motion: reduce)` rules that disable or simplify animations, and don't flag this as an accessibility issue to "fix". People turn that setting on without knowing it and then think the site is broken.
- Brand colors: navy `#0F2B46` and orange `#F2A03D`. Brand fonts: Comfortaa (display/headings) and Montserrat (body). Don't introduce other brand colors or fonts.

Static site with no build step, package manager or linter: the whole site is `index.html` plus `assets/` (`logo.png`, and `photos/` for CMS uploads) and `data/photos.json`. It is deployed via GitHub Pages from `main` (`.nojekyll` disables Jekyll processing). The sign-up form's backend is a separate Cloudflare Worker in `worker/` (see `worker/README.md`), deployed with `npx wrangler deploy`, not by GitHub Pages; the Telegram bot token and chat id live only in Worker secrets.

Preview locally by opening `index.html` directly or serving the folder, e.g. `python3 -m http.server 8000`.

## Responsive check

`tools/check_responsive.py` (Playwright, Chromium + WebKit) takes full-page screenshots at 19 widths (280–1920), light and dark, plus landscape for phones and the sign-up modal on touch sizes. It also reports horizontal scroll, elements past the screen edge, contrast below 4.5:1 (3:1 for large text), touch targets under 44×44 and inputs under 16px. It exits 1 if anything is found.

```
python3 -m venv tools/.venv && tools/.venv/bin/pip install playwright pillow
tools/.venv/bin/python -m playwright install chromium webkit
tools/.venv/bin/python tools/check_responsive.py --out tools/screens/latest   # full run, ~3 min
tools/.venv/bin/python tools/check_responsive.py --widths 320 --engines webkit --schemes dark --no-shots   # quick subset
```

Results go to `<out>/report.md`. `tools/screens/` and `tools/.venv/` are gitignored: never commit screenshots. Light mode at ≥1024px must stay visually unchanged; diff against a baseline run when touching shared styles.

## How `index.html` is built

- **One file, mostly inline styles.** Layout and visuals live in `style="..."` attributes on each element. The single `<style>` block in `<head>` holds only what inline styles can't express: `@keyframes`, `@property`, scroll-driven animations, media queries, `:hover`/`:focus` states, and dark mode.
- **Color tokens with fallbacks.** Inline styles use `var(--token, #lightValue)`, e.g. `var(--bg-card, #FFFFFF)`. The light values exist only as these fallbacks; the `--*` custom properties are defined *only* inside `@media (prefers-color-scheme: dark)` on `:root`. To add a themed color, use the `var(--name, #light)` pattern inline and add `--name` to the dark-mode `:root` block. Hardcoded colors without a `var()` will not adapt to dark mode (some elements, like `.pv-in` inputs, get explicit dark overrides in that block instead).
- **`pv-` class prefix** marks behaviors defined in `<style>`: animations (`pv-reveal`, `pv-tilt`, `pv-slide-l/r`, `pv-hero-out`, `pv-progress` use `animation-timeline: view()/scroll()` inside `@supports`, with a fallback), marquees (`pv-kin`, `pv-marquee`), and interaction/layout helpers (`pv-card`, `pv-btn`, `pv-bento`, `pv-nav`, …).- **Small-screen fixes** (down to 280px) are `!important` overrides in media queries, targeting `pv-` classes added for that purpose (`pv-timeline`, `pv-glass`, `pv-comp-title`, `pv-group-cta`, `pv-tap`, …) or section ids. Don't target elements by matching inline style text (`[style*="…"]`): add a class instead.
- **Safe areas:** `viewport-fit=cover` is on, so content containers carry `pv-wrap`, which keeps side padding ≥ `env(safe-area-inset-*)`. A new full-width section needs `pv-wrap` too. Hover effects live inside `@media (hover: hover) and (pointer: fine)`.
- **SVG colors in dark mode:** presentation attributes like `stroke="#1B5E96"` can't use `var()`, so themed icons use `style="stroke: var(--ic-blue, #1B5E96)"` instead (likewise `--ic-brown`, `--mtn*`, `--map-*`).
- **Sections** are `<section id="...">` anchors used by the header nav: `top`, `about`, `groups`, `activities`, `team`, `schedule`, `compensation`, `contacts`, then `footer`.
- **Sign-up modal** (`#signup`) and the only script sit at the end of the body. Any element with `data-open-form="<group>"` opens the modal and preselects that group; `data-group` / `data-time` buttons are toggle-pills that write into hidden inputs. On submit, the form POSTs `FormData` to the Worker URL in the form's `data-endpoint` attribute: the button shows «Надсилаємо…» and is disabled until the reply; `{"ok":true}` shows `#signup-done`, anything else shows `#signup-error` (with the phone number) and keeps the entered data. The hidden `website` input is a honeypot: keep it hidden and empty.
- Both brand fonts are loaded from Google Fonts in `<head>`.

## Photos and Pages CMS

- Photo slots are elements with `data-photo-slot="<id>"`: the seven `.pv-media` cards in `#activities` (experiments, chess, cooking, sensory, creativity, summer-camp, holidays) and the seven team avatars. Their photos live in `data/photos.json` (`{"slots":[{id, caption, photos:[{src, alt, focusY?, focusX?}]}]}`); the script at the end of the body fetches it and replaces the placeholder: one photo → plain `<img>`, several → `.pv-ph-track` scroll-snap carousel with orange dots and hover-only arrows. In cards a soft navy gradient (`.pv-media .pv-ph::after`, bottom ~40%, stronger in dark mode) sits under the caption plate; `.pv-ph` has `z-index:0` so the gradient never paints over the plate. Dots go bottom-right, in line with a pill caption, or above the right edge of a wide `.pv-glass` plate (placed by JS from `offsetTop`, so transforms don't skew it). No photos or a failed fetch → the HTML placeholder stays. A new slot needs both the attribute and an entry in the JSON (and `min`/`max` in `.pages.yml`).
- Framing: optional `focusY` (`верх`/`центр`/`низ` → 20/50/80%, default `верх` — kids' faces) and `focusX` (`ліворуч`/`центр`/`праворуч`, default `центр`) become `object-position` on each `<img>`.
- At ≤600px the Experiments card's `.pv-glass` turns into a compact pill like the other cards (title + icon, `.pv-glass-desc` hidden); wider screens keep the full plate. Dots sit in line with a pill plate when there's room, otherwise above its right edge (always the case for the wide desktop Experiments plate).
- `src` may start with `/` (Pages CMS writes `/assets/photos/…`); the script strips it so paths stay relative for the GitHub Pages subpath. `fetch` doesn't work over `file://`: preview photos via `python3 -m http.server`.
- `.pages.yml` configures Pages CMS (field labels in Ukrainian). Blocks are fixed; admins only add, remove and reorder photos.
- `.github/workflows/compress-photos.yml` runs `tools/compress_photos.py` on pushes touching `assets/photos/`: longest side ≤1600px, ≤~300 KB, EXIF stripped, HEIC/PNG→JPG (paths in the JSON are rewritten), then commits back.
