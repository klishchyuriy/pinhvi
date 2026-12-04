#!/usr/bin/env python3
"""Порівнює стару версію сайту з новою збіркою Astro (dist/). Стара — або index.html з git-ревізії
(за замовчуванням ab31975, останній коміт до переходу на Astro), або тека з попередньою збіркою (--old-dir): повносторінкові скріни й DOM після виконання скриптів.

Пристрої: десктоп 1440×900 (Chromium), iPhone SE (WebKit), Android Pixel 7 (Chromium),
кожен у світлій і темній темі. Анімації заморожуються так само, як у check_responsive.py.

    npm run build
    tools/.venv/bin/python tools/compare_versions.py --out tools/screens/astro-compare

Звіт: <out>/report.md, скріни old-*.png / new-*.png і різниця diff-*.png (червоним).
Код виходу 1, якщо є піксельні або DOM-розбіжності.
"""
import argparse
import difflib
import pathlib
import re
import subprocess
import sys
import tempfile

from PIL import Image, ImageChops
from playwright.sync_api import sync_playwright

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from check_responsive import FREEZE_CSS, FREEZE_JS  # noqa: E402
from static_server import serve  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parent.parent

DEVICES = {
    "desktop": dict(engine="chromium", viewport={"width": 1440, "height": 900}, device_scale_factor=1),
    "iphone-se": dict(engine="webkit", viewport={"width": 375, "height": 667}, device_scale_factor=2,
                      is_mobile=True, has_touch=True),
    "android": dict(engine="chromium", viewport={"width": 412, "height": 915}, device_scale_factor=2.625,
                    is_mobile=True, has_touch=True),
}

# Прокрутка до низу й назад (як людина), потім чекаємо фото (не довше 10 с) і шрифти
SETTLE_JS = """
async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  for (let y = 0; y < document.documentElement.scrollHeight; y += innerHeight / 2) { scrollTo(0, y); await sleep(60); }
  scrollTo(0, 0);
  // фото в каруселях за горизонтальним краєм lazy-завантаження не підтягує — вантажимо всі одразу
  document.querySelectorAll('img[loading="lazy"]').forEach(i => { i.loading = 'eager'; });
  const all = Promise.all([...document.images].map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; })));
  await Promise.race([all, sleep(10000)]);
  await document.fonts.ready;
  await sleep(300);
}
"""

# DOM після скриптів: без <script>/<style>, з однаковим написанням шляхів (assets/ → /assets/)
DOM_JS = """
() => {
  const b = document.body.cloneNode(true);
  b.querySelectorAll('script,style').forEach(e => e.remove());
  return b.outerHTML;
}
"""


def norm_dom(html):
    html = re.sub(r'(src|href)="(assets|data)/', r'\1="/\2/', html)
    html = re.sub(r">\s+<", ">\n<", html)
    html = re.sub(r"[ \t]+", " ", html)
    return [l.strip() for l in html.split("\n") if l.strip()]


def old_site(rev, tmp):
    """Витягує стару версію з git (index.html + assets/ + data/) у тимчасову теку."""
    tar = subprocess.run(["git", "archive", rev, "index.html", "assets", "data"], cwd=ROOT, capture_output=True, check=True).stdout
    subprocess.run(["tar", "-x", "-C", str(tmp)], input=tar, check=True)
    return tmp


def shoot(pw, url, dev, scheme, path):
    d = dict(DEVICES[dev])
    browser = getattr(pw, d.pop("engine")).launch()
    ctx = browser.new_context(color_scheme=scheme, reduced_motion="no-preference", **d)
    page = ctx.new_page()
    page.goto(url, wait_until="load")
    page.wait_for_timeout(500)  # fetch photos.json і побудова фото
    page.evaluate(SETTLE_JS)
    page.add_style_tag(content=FREEZE_CSS)
    page.wait_for_timeout(300)
    page.evaluate(FREEZE_JS)
    page.screenshot(path=str(path), full_page=True, animations="disabled")
    dom = page.evaluate(DOM_JS)
    browser.close()
    return dom


def diff_images(a, b, out):
    ia, ib = Image.open(a).convert("RGB"), Image.open(b).convert("RGB")
    if ia.size != ib.size:
        return f"розмір різний: {ia.size} → {ib.size}", None
    d = ImageChops.difference(ia, ib).convert("L").point(lambda v: 255 if v > 24 else 0)
    box = d.getbbox()
    if not box:
        return None, None
    n = sum(1 for v in d.getdata() if v)
    overlay = ib.copy()
    overlay.paste((255, 0, 0), mask=d)
    Image.blend(ib, overlay, 0.6).save(out)
    return f"{n} пікс. ({n / (ia.width * ia.height):.3%}), область {box}", out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--old-rev", default="ab31975", help="git-ревізія зі старим index.html у корені (до Astro)")
    ap.add_argument("--old-dir", default="", help="або тека з попередньою збіркою dist/")
    ap.add_argument("--new-dir", default=str(ROOT / "dist"))
    ap.add_argument("--out", default=str(ROOT / "tools" / "screens" / "astro-compare"))
    ap.add_argument("--devices", default=",".join(DEVICES))
    ap.add_argument("--schemes", default="light,dark")
    args = ap.parse_args()
    out = pathlib.Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    lines, bad = ["# Стара vs нова версія", ""], False
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw, \
            serve(args.old_dir or old_site(args.old_rev, pathlib.Path(tmp))) as old_url, serve(args.new_dir) as new_url:
        for dev in args.devices.split(","):
            for scheme in args.schemes.split(","):
                key = f"{dev}-{scheme}"
                a, b = out / f"old-{key}.png", out / f"new-{key}.png"
                dom_a = norm_dom(shoot(pw, old_url, dev, scheme, a))
                dom_b = norm_dom(shoot(pw, new_url, dev, scheme, b))
                pix, diff_png = diff_images(a, b, out / f"diff-{key}.png")
                dom = list(difflib.unified_diff(dom_a, dom_b, "old", "new", lineterm="", n=0))
                status = "✅ збігається" if not pix and not dom else "❌ є розбіжності"
                bad |= bool(pix or dom)
                print(f"{key}: {status}" + (f" — {pix}" if pix else "") + (f" — DOM: {len(dom)} рядків diff" if dom else ""))
                lines += [f"## {key}: {status}", ""]
                if pix:
                    lines += [f"- Пікселі: {pix}" + (f", див. `{diff_png.name}`" if diff_png else ""), ""]
                if dom:
                    lines += ["- DOM:", "", "```diff", *[l[:300] for l in dom[:60]], "```", ""]
    (out / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"Звіт: {out / 'report.md'}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
