# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Landing page for the private kindergarten «Пінгві» (Kyiv, Teremky, Park Land residential complex). All site copy is in Ukrainian; commit messages are written in Ukrainian too.

## Rules

- Always reply to the user in Ukrainian.
- Do not change the site's texts (copy, headings, labels) unless the user explicitly asks for that specific text change.
- Never push to `main`. Work on a separate branch.
- Brand colors: navy `#0F2B46` and orange `#F2A03D`. Brand fonts: Comfortaa (display/headings) and Montserrat (body). Don't introduce other brand colors or fonts.

Static site with no build step, package manager, linter or tests: the whole site is `index.html` plus `assets/` (currently just `logo.png`). It is deployed via GitHub Pages from `main` (`.nojekyll` disables Jekyll processing).

Preview locally by opening `index.html` directly or serving the folder, e.g. `python3 -m http.server 8000`.

## How `index.html` is built

- **One file, mostly inline styles.** Layout and visuals live in `style="..."` attributes on each element. The single `<style>` block in `<head>` holds only what inline styles can't express: `@keyframes`, `@property`, scroll-driven animations, media queries, `:hover`/`:focus` states, and dark mode.
- **Color tokens with fallbacks.** Inline styles use `var(--token, #lightValue)`, e.g. `var(--bg-card, #FFFFFF)`. The light values exist only as these fallbacks; the `--*` custom properties are defined *only* inside `@media (prefers-color-scheme: dark)` on `:root`. To add a themed color, use the `var(--name, #light)` pattern inline and add `--name` to the dark-mode `:root` block. Hardcoded colors without a `var()` will not adapt to dark mode (some elements, like `.pv-in` inputs, get explicit dark overrides in that block instead).
- **`pv-` class prefix** marks behaviors defined in `<style>`: animations (`pv-reveal`, `pv-tilt`, `pv-slide-l/r`, `pv-hero-out`, `pv-progress` use `animation-timeline: view()/scroll()` inside `@supports`, with a fallback), marquees (`pv-kin`, `pv-marquee`), and interaction/layout helpers (`pv-card`, `pv-btn`, `pv-bento`, `pv-nav`, …). Respect `prefers-reduced-motion` when adding animations.
- **Small-screen fixes** (down to 320px / iPhone SE) are in a block of `!important` overrides scoped by section id (`#compensation`, `#schedule`) and sometimes by attribute selectors matching inline style text (e.g. `[style*="left: 156px"]`). If you change those inline values, update the matching selector or the override silently stops applying.
- **Sections** are `<section id="...">` anchors used by the header nav: `top`, `about`, `groups`, `activities`, `team`, `schedule`, `compensation`, `contacts`, then `footer`.
- **Sign-up modal** (`#signup`) and the only script sit at the end of the body. Any element with `data-open-form="<group>"` opens the modal and preselects that group; `data-group` / `data-time` buttons are toggle-pills that write into hidden inputs. On submit, the form POSTs `FormData` to the URL in the form's `data-endpoint` attribute if present (none is set yet, so submissions currently go nowhere) and then shows `#signup-done`.
- Both brand fonts are loaded from Google Fonts in `<head>`.
