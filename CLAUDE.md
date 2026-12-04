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

Site built with **Astro + TypeScript** (static output, no UI framework): the landing page plus a «Новини» (news) section. `npm run build` runs `astro check` (strict TS) and `astro build` into `dist/`. Node version is in `.nvmrc`. It is deployed to GitHub Pages by `.github/workflows/deploy.yml` (on push to `main` and `workflow_dispatch`; Pages source must be «GitHub Actions»); the custom domain `pinhvi.com.ua` is set in repo Settings → Pages (`public/CNAME` is kept as a copy). The sign-up form's backend is a separate Cloudflare Worker in `worker/` (see `worker/README.md`), deployed with `npx wrangler deploy`, not by GitHub Pages; the Telegram bot token and chat id live only in Worker secrets. Don't touch `worker/` as part of site work.

```
npm ci
npm run dev       # http://localhost:4321, drafts visible
npm run build     # astro check + build → dist/
npm run preview   # serve dist/
```

Layout:

- `src/layouts/Base.astro`: `<head>` (title, description, canonical from the URL, Open Graph/Twitter, fonts, theme-color, the inline `pv-io` detector), the page wrapper, `Header`, `Footer`, `SignupModal` and the shared scripts. Props default to the home page; `noindex` adds `robots: noindex`; `image` overrides `og:image` (default `/assets/og-image.jpg` with its size/type tags). JSON-LD goes into `<slot name="head">`.
- `src/pages/index.astro`: home page; the sections are components in `src/components/` in page order (`Hero`, `Tapes`, `About`, `KidsMarquee`, `Groups`, `Activities`, `Team`, `Schedule`, `Compensation`, `Contacts`). The `Preschool`/`ChildCare` JSON-LD lives here.
- `src/styles/global.css`: the single global stylesheet (what used to be the `<style>` block). Imported in `Base.astro` and inlined into `<head>` (`build.inlineStylesheets: 'always'`); CSS minification is off on purpose (`vite.build.cssMinify: false`) so `@property`, `@supports` and scroll-driven animations stay as written. Don't use Astro scoped `<style>` in components.
- `src/scripts/*.ts`: `reveal-fallback.ts` (IntersectionObserver fallback + «Режим дня» timeline progress), `signup.ts` (modal and form), `photos.ts` (photo slots and carousels, home page only). Bundled as module scripts. The `pv-io` detector stays `is:inline` in `<head>` because it must run before first paint.
- `public/`: copied as-is: `assets/` (logo, og-image, `photos/`, `novyny/`), `data/photos.json`, `robots.txt`, `CNAME`.
- `astro.config.mjs`: `site`, `trailingSlash: 'always'`, `compressHTML: false` (whitespace between inline elements affects layout), sitemap. `@astrojs/sitemap` writes `sitemap-index.xml` (+ `sitemap-0.xml`), referenced from `robots.txt`.
- All paths are root-absolute (`/assets/…`): the site lives at the domain root and news pages are nested.

## News («Новини»)

- Markdown files in `src/content/novyny/`, schema in `src/content.config.ts`: `title`, `date`, `cover?` (root path like `/assets/novyny/x.jpg`), `coverAlt?`, `description?` (meta/OG; falls back to the first paragraph), `draft` (default `false` in the schema, `true` for new entries created in Pages CMS), Markdown body.
- URL is `/novyny/<id>/`, where id is the file name transliterated to Latin (KMU 2010) by `src/lib/news-files.mjs`; Pages CMS names files `{year}-{month}-{day}-{title}.md` in Cyrillic.
- Drafts are not built in production (no page, not in the list, not in the sitemap) and are visible in `npm run dev`. `src/content/novyny/2026-12-04-testova-novyna.md` is a test draft.
- `/novyny/` (`src/pages/novyny/index.astro`) lists news newest first; while there are no published news it has `noindex` and is left out of the sitemap (filter in `astro.config.mjs`, which reads frontmatter via `publishedNews()` since config can't use `astro:content`). `src/pages/novyny/[slug].astro` renders one item with `og:type=article`, cover as `og:image` and `NewsArticle` JSON-LD.
- News pages use the same inline-style + `var(--token, #light)` approach; Markdown output is styled by `.pv-prose` in `global.css`. The header shows no «Новини» link yet (owner's decision until news are published); on non-home pages nav anchors point to `/#…`.

## Checks

All Playwright tools serve `dist/` over HTTP themselves (`tools/static_server.py`), so run `npm run build` first. `fetch('/data/photos.json')` and root paths don't work over `file://`.

```
python3 -m venv tools/.venv && tools/.venv/bin/pip install playwright pillow
tools/.venv/bin/python -m playwright install chromium webkit
tools/.venv/bin/python tools/check_responsive.py --out tools/screens/latest   # full run, ~3 min
tools/.venv/bin/python tools/check_responsive.py --widths 320 --engines webkit --schemes dark --no-shots   # quick subset
tools/.venv/bin/python tools/check_responsive.py --page /novyny/ --no-modal   # another page
tools/.venv/bin/python tools/compare_versions.py   # pixel + DOM diff vs the pre-Astro site (or --old-dir <earlier dist>)
tools/.venv/bin/python tools/check_form.py   # sign-up form with the Worker request intercepted
```

- `check_responsive.py` (Chromium + WebKit) takes full-page screenshots at 19 widths (280–1920), light and dark, plus landscape for phones and the sign-up modal on touch sizes. It reports horizontal scroll, elements past the screen edge, contrast below 4.5:1 (3:1 for large text), touch targets under 44×44 and inputs under 16px, and exits 1 if anything is found. `--url` checks an already running site instead of `dist/`.
- `compare_versions.py` screenshots the home page of a git revision and of `dist/` on desktop 1440 (Chromium), iPhone SE (WebKit) and Pixel 7 (Chromium), light and dark, and diffs pixels and the post-script DOM. `--old-rev` (default `ab31975`, the last pre-Astro commit) must have `index.html` at the root; to compare two Astro builds, pass a saved earlier build with `--old-dir`.
- `check_form.py` never contacts the real Worker: Playwright intercepts the request to `data-endpoint` and checks the modal, «Надсилаємо…», success/error states and the submitted fields.

Results go to `<out>/report.md`. `tools/screens/` and `tools/.venv/` are gitignored: never commit screenshots. Light mode at ≥1024px must stay visually unchanged; diff against a baseline run when touching shared styles.

## How the markup is built

- **Mostly inline styles.** Layout and visuals live in `style="..."` attributes on each element (copied 1:1 from the old single-file site). `src/styles/global.css` holds only what inline styles can't express: `@keyframes`, `@property`, scroll-driven animations, media queries, `:hover`/`:focus` states, and dark mode.
- **Color tokens with fallbacks.** Inline styles use `var(--token, #lightValue)`, e.g. `var(--bg-card, #FFFFFF)`. The light values exist only as these fallbacks; the `--*` custom properties are defined *only* inside `@media (prefers-color-scheme: dark)` on `:root`. To add a themed color, use the `var(--name, #light)` pattern inline and add `--name` to the dark-mode `:root` block. Hardcoded colors without a `var()` will not adapt to dark mode (some elements, like `.pv-in` inputs, get explicit dark overrides in that block instead).
- **`pv-` class prefix** marks behaviors defined in `global.css`: animations (`pv-reveal`, `pv-tilt`, `pv-slide-l/r`, `pv-hero-out`, `pv-progress` use `animation-timeline: view()/scroll()` inside `@supports`, with a fallback), marquees (`pv-kin`, `pv-marquee`), and interaction/layout helpers (`pv-card`, `pv-btn`, `pv-bento`, `pv-nav`, …).
- **Small-screen fixes** (down to 280px) are `!important` overrides in media queries, targeting `pv-` classes added for that purpose (`pv-timeline`, `pv-glass`, `pv-comp-title`, `pv-group-cta`, `pv-tap`, …) or section ids. Don't target elements by matching inline style text (`[style*="…"]`): add a class instead.
- **Safe areas:** `viewport-fit=cover` is on, so content containers carry `pv-wrap`, which keeps side padding ≥ `env(safe-area-inset-*)`. A new full-width section needs `pv-wrap` too. Hover effects live inside `@media (hover: hover) and (pointer: fine)`.
- **SVG colors in dark mode:** presentation attributes like `stroke="#1B5E96"` can't use `var()`, so themed icons use `style="stroke: var(--ic-blue, #1B5E96)"` instead (likewise `--ic-brown`, `--mtn*`, `--map-*`).
- **Sections** are `<section id="...">` anchors used by the header nav: `top`, `about`, `groups`, `activities`, `team`, `schedule`, `compensation`, `contacts`, then `footer`.
- **Sign-up modal** (`#signup`, `src/components/SignupModal.astro`) is on every page via `Base.astro`; its logic is `src/scripts/signup.ts`. Any element with `data-open-form="<group>"` opens the modal and preselects that group; `data-group` / `data-time` buttons are toggle-pills that write into hidden inputs. On submit, the form POSTs `FormData` to the Worker URL in the form's `data-endpoint` attribute: the button shows «Надсилаємо…» and is disabled until the reply; `{"ok":true}` shows `#signup-done`, anything else shows `#signup-error` (with the phone number) and keeps the entered data. The hidden `website` input is a honeypot: keep it hidden and empty.
- Both brand fonts are loaded from Google Fonts in `<head>`.

## Photos and Pages CMS

- Photo slots are elements with `data-photo-slot="<id>"`: the seven `.pv-media` cards in `#activities` (experiments, chess, cooking, sensory, creativity, summer-camp, holidays) and the seven team avatars. Their photos live in `public/data/photos.json` (`{"slots":[{id, caption, photos:[{src, alt, focusY?, focusX?}]}]}`); `src/scripts/photos.ts` fetches `/data/photos.json` at runtime and replaces the placeholder: one photo → plain `<img>`, several → `.pv-ph-track` scroll-snap carousel with orange dots and hover-only arrows. In cards a soft navy gradient (`.pv-media .pv-ph::after`, bottom ~40%, stronger in dark mode) sits under the caption plate; `.pv-ph` has `z-index:0` so the gradient never paints over the plate. Dots go bottom-right, in line with a pill caption, or above the right edge of a wide `.pv-glass` plate (placed by JS from `offsetTop`, so transforms don't skew it). No photos or a failed fetch → the HTML placeholder stays. A new slot needs both the attribute and an entry in the JSON (and `min`/`max` in `.pages.yml`).
- Framing: optional `focusY` (`верх`/`центр`/`низ` → 20/50/80%, default `верх` — kids' faces) and `focusX` (`ліворуч`/`центр`/`праворуч`, default `центр`) become `object-position` on each `<img>`.
- At ≤600px the Experiments card's `.pv-glass` turns into a compact pill like the other cards (title + icon, `.pv-glass-desc` hidden); wider screens keep the full plate. Dots sit in line with a pill plate when there's room, otherwise above its right edge (always the case for the wide desktop Experiments plate).
- `src` is normalised to a root path (Pages CMS writes `/assets/photos/…`, older entries may lack the leading `/`). Files live in `public/assets/photos/`.
- `.pages.yml` configures Pages CMS (field labels in Ukrainian; Pages CMS reads it from `main`). Media libraries map `public/assets/photos` and `public/assets/novyny` (input) to `/assets/…` (output). Photo blocks are fixed; admins only add, remove and reorder photos. The `novyny` collection edits news (new entries start as drafts).
- `.github/workflows/compress-photos.yml` runs `tools/compress_photos.py` on pushes touching `public/assets/photos/` or `public/assets/novyny/`: longest side ≤1600px, ≤~300 KB, EXIF stripped, HEIC/PNG→JPG (paths in `public/data/photos.json` and in news Markdown are rewritten), then commits back and, on `main`, triggers `deploy.yml` via `gh workflow run` (a `GITHUB_TOKEN` push doesn't trigger other workflows).
