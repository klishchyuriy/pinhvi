#!/usr/bin/env python3
"""Адаптивність «Пінгві»: full-page скріни і автоматичні перевірки.

Перевіряє зібраний сайт: спершу `npm run build`, скрипт сам роздає dist/ через HTTP.

Запуск (з кореня репозиторію):
    python3 -m venv tools/.venv
    tools/.venv/bin/pip install playwright pillow
    tools/.venv/bin/python -m playwright install chromium webkit
    tools/.venv/bin/python tools/check_responsive.py --out tools/screens/after

Опції:
    --url http://localhost:4321/  перевірити вже запущений сайт замість dist/
    --page /novyny/             інша сторінка (шлях від кореня), за замовчуванням головна
    --engines chromium,webkit   рушії
    --widths 320,375            лише ці ширини
    --schemes light,dark        режими
    --no-shots                  тільки перевірки, без скрінів
    --no-modal                  без перевірки модалки запису
    --zoom 1,1.15,1.25          ще й зі збільшеним масштабом сторінки
    --portrait-only             без горизонтальної орієнтації

Що робить:
  * скріни на кожній ширині, у світлому й темному режимі, для телефонів (< 600px)
    ще й у горизонтальній орієнтації; для телефонів і планшетів також відкриває
    модалку запису і робить її скрін;
  * шукає горизонтальний скрол, елементи за краєм екрана, текст із низьким
    контрастом, замалі кнопки/посилання (< 44×44, лише для сенсорних екранів)
    і поля вводу з шрифтом < 16px.
Звіт: <out>/report.md і <out>/report.json. Код виходу 1, якщо є проблеми.
Скріни не комітимо: tools/screens/ є в .gitignore.
"""
import argparse
import json
import pathlib
import sys
from collections import defaultdict

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from static_server import serve  # noqa: E402

# ширина -> висота в портретній орієнтації (типові пристрої)
WIDTHS = {
    280: 653,   # Galaxy Fold (1-ше покоління), складений
    320: 568,   # iPhone 5 / SE (1-ше покоління)
    344: 882,   # Galaxy Z Fold, складений
    360: 780,   # бюджетні Android, Galaxy S
    375: 667,   # iPhone 6/7/8/SE 2-3
    390: 844,   # iPhone 12–14
    393: 852,   # iPhone 15/16, Pixel
    402: 874,   # iPhone 16 Pro / 17 Pro
    412: 915,   # Pixel, Galaxy S Ultra
    414: 896,   # iPhone XR / 11 / Plus
    430: 932,   # iPhone Pro Max / Plus
    440: 956,   # iPhone 16 Pro Max / 17 Pro Max
    600: 960,   # малі планшети, Z Fold розкладений (портрет)
    768: 1024,  # iPad mini / класичний iPad
    820: 1180,  # iPad Air / iPad 10
    1024: 1366, # iPad Pro / малі ноутбуки
    1280: 800,
    1440: 900,
    1920: 1080,
}
PHONE_MAX = 599     # < 600: телефон, знімаємо ще й горизонтально
TOUCH_MAX = 1023    # < 1024: сенсорний пристрій (is_mobile + has_touch)

# Scroll-driven анімації в headless-скріні лишаються на першому кадрі (порожньо).
FREEZE_CSS = """
.pv-reveal,.pv-tilt,.pv-slide-l,.pv-slide-r,.pv-hero-out{animation:none!important}
.pv-io .pv-reveal,.pv-io .pv-tilt{opacity:1!important}
.pv-tl-fill,.pv-tl-dot,.pv-tl-in{animation:none!important;opacity:1!important}
"""

# Разові анімації домотуємо до кінця, нескінченні ставимо на паузу в одній точці,
# щоб скріни «до/після» були порівнянні.
FREEZE_JS = """
() => {
  for (const a of document.getAnimations()) {
    try {
      const t = a.effect.getTiming();
      if (t.iterations === Infinity) {
        a.pause();
        const d = typeof t.duration === 'number' ? t.duration : 0;
        a.currentTime = d * 0.35 + (t.delay > 0 ? 0 : 0);
      } else {
        a.finish();
      }
    } catch (e) {}
  }
}
"""

CHECK_JS = r"""
(opts) => {
  const vw = document.documentElement.clientWidth;
  const out = {hscroll: null, overflow: [], contrast: [], targets: [], inputs: [], placeholder: [], wrap: []};

  const desc = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    const cls = [...el.classList].filter(c => c.startsWith('pv-')).slice(0, 2);
    if (cls.length) s += '.' + cls.join('.');
    const sec = el.closest('section[id],header,footer,#signup');
    const where = sec ? (sec.id ? '#' + sec.id : sec.tagName.toLowerCase()) : '';
    let txt = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ');
    if (txt.length > 40) txt = txt.slice(0, 40) + '…';
    return (where ? where + ' ' : '') + s + (txt ? ` «${txt}»` : '');
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  };
  const inAriaHidden = (el) => !!el.closest('[aria-hidden="true"]');
  const wrapper = document.body.firstElementChild;
  const isGlobal = (el) => el === document.documentElement || el === document.body || el === wrapper;

  // 1. горизонтальний скрол
  const sw = document.documentElement.scrollWidth;
  if (sw > vw + 1) out.hscroll = `scrollWidth ${sw} > ${vw}`;

  // 2. елементи за краєм екрана
  const flagged = new Set();
  for (const el of document.body.querySelectorAll('*')) {
    if (el.closest('#signup') && !opts.modal) continue;
    if (!opts.modal && el.closest('[hidden]')) continue;
    if (['SCRIPT', 'STYLE', 'BR'].includes(el.tagName)) continue;
    if (inAriaHidden(el) || !visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right <= vw + 1 && r.left >= -1) continue;
    if (getComputedStyle(el).position === 'fixed' && el.classList.contains('pv-progress')) continue;
    // обрізаний навмисним контейнером (картка, стрічка) — не проблема
    let clipped = false;
    for (let p = el.parentElement; p; p = p.parentElement) {
      if (isGlobal(p)) break;
      const cs = getComputedStyle(p);
      if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') { clipped = true; break; }
    }
    if (clipped) continue;
    if (el.parentElement && flagged.has(el.parentElement)) { flagged.add(el); continue; }
    flagged.add(el);
    out.overflow.push(`${desc(el)} | x ${Math.round(r.left)}…${Math.round(r.right)} (екран ${vw})`);
  }

  // 3. контраст
  const parse = (c) => {
    const m = c.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(/[\s,\/]+/).filter(Boolean).map(parseFloat);
    return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
  };
  const lum = ([r, g, b]) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const blend = (top, bottom) => {
    const a = top[3];
    return [0, 1, 2].map(i => top[i] * a + bottom[i] * (1 - a)).concat([1]);
  };
  const pageBg = parse(getComputedStyle(document.body).backgroundColor) || [255, 255, 255, 1];
  const effectiveBg = (el) => {
    const layers = [];
    let opacity = 1;
    for (let p = el; p; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.backgroundImage && cs.backgroundImage !== 'none') return null;
      const bg = parse(cs.backgroundColor);
      if (bg && bg[3] > 0) { layers.push(bg); if (bg[3] >= 1) break; }
      if (!layers.length) opacity *= parseFloat(cs.opacity);
    }
    let c = [pageBg[0], pageBg[1], pageBg[2], 1];
    for (const l of layers.reverse()) c = blend(l, c);
    return {bg: c, opacity};
  };
  const seen = new Set();
  for (const el of document.body.querySelectorAll('*')) {
    if (!opts.modal && el.closest('#signup')) continue;
    if (opts.modal && !el.closest('#signup')) continue;
    const own = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
    if (!own || inAriaHidden(el) || !visible(el)) continue;
    const cs = getComputedStyle(el);
    const fg = parse(cs.color);
    const eb = effectiveBg(el);
    if (!fg || !eb) continue;
    const text = blend([fg[0], fg[1], fg[2], fg[3] * eb.opacity], eb.bg);
    const L1 = lum(text), L2 = lum(eb.bg);
    const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
    const size = parseFloat(cs.fontSize), weight = parseInt(cs.fontWeight, 10);
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    const need = large ? 3 : 4.5;
    if (ratio < need) {
      const key = desc(el);
      if (seen.has(key)) continue;
      seen.add(key);
      out.contrast.push(`${key} | ${ratio.toFixed(2)}:1 (треба ${need}), ${cs.color} на rgb(${eb.bg.slice(0, 3).map(Math.round).join(',')})`);
    }
  }

  // 4. замалі кнопки й посилання (лише сенсорні екрани)
  if (opts.touch) {
    const sel = 'a[href],button,input:not([type=hidden]),select,textarea,[role=button]';
    for (const el of document.querySelectorAll(sel)) {
      if (!opts.modal && el.closest('#signup')) continue;
      if (opts.modal && !el.closest('#signup')) continue;
      if (!visible(el)) continue;
      const cs = getComputedStyle(el);
      // посилання всередині речення — виняток WCAG 2.5.8
      if (cs.display === 'inline' && el.parentElement && [...el.parentElement.childNodes].some(n => n !== el && n.nodeType === 3 && n.textContent.trim())) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 44 - 0.5 || r.height < 44 - 0.5) out.targets.push(`${desc(el)} | ${Math.round(r.width)}×${Math.round(r.height)}`);
    }
  }

  // 5. поля вводу з шрифтом < 16px (iOS зумить сторінку)
  for (const el of document.querySelectorAll('input:not([type=hidden]),select,textarea')) {
    const fs = parseFloat(getComputedStyle(el).fontSize);
    if (fs < 16) out.inputs.push(`${desc(el)} | ${fs}px`);
  }

  // 6. плейсхолдер видно повністю (лише у відкритій модалці)
  if (opts.modal) {
    for (const el of document.querySelectorAll('#signup input[placeholder],#signup textarea[placeholder]')) {
      if (!visible(el)) continue;
      const cs = getComputedStyle(el);
      const innerW = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const m = document.createElement('div');
      m.textContent = el.placeholder;
      const ps = getComputedStyle(el, '::placeholder');
      m.style.cssText = `position:absolute;visibility:hidden;left:-9999px;top:0;box-sizing:content-box;font:${cs.fontStyle} ${cs.fontWeight} ${ps.fontSize || cs.fontSize}/${cs.lineHeight} ${cs.fontFamily};letter-spacing:${cs.letterSpacing};` +
        (el.tagName === 'TEXTAREA' ? `width:${innerW}px;white-space:pre-wrap;word-wrap:break-word` : 'white-space:pre');
      document.body.appendChild(m);
      const r = m.getBoundingClientRect(); m.remove();
      const innerH = el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      if (el.tagName === 'TEXTAREA' ? r.height > innerH + 1 : r.width > innerW + 1)
        out.placeholder.push(`${desc(el)} | «${el.placeholder}»: ${Math.round(el.tagName === 'TEXTAREA' ? r.height : r.width)} > ${Math.round(el.tagName === 'TEXTAREA' ? innerH : innerW)}px`);
    }
  }

  // 7. номери телефону й час у таймлайні — в один рядок
  for (const el of document.querySelectorAll(opts.modal ? '#signup a[href^="tel:"]' : 'a[href^="tel:"]:not(#signup *),#schedule .pv-tl-row > span:first-child')) {
    if (!visible(el) || !el.textContent.trim()) continue;
    const tops = new Set();
    const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      if (!n.textContent.trim()) continue;
      const rg = document.createRange(); rg.selectNodeContents(n);
      for (const r of rg.getClientRects()) if (r.width > 1) tops.add(Math.round(r.top));
    }
    if (tops.size > 1) out.wrap.push(`${desc(el)} | ${tops.size} рядки`);
  }
  return out;
}
"""


def run(args):
    out_dir = pathlib.Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    widths = [int(w) for w in args.widths.split(",")] if args.widths else list(WIDTHS)
    schemes = args.schemes.split(",")
    zooms = [float(z) for z in args.zoom.split(",")]
    results = []

    with sync_playwright() as pw:
        for engine in args.engines.split(","):
            browser = getattr(pw, engine).launch()
            for w, zoom in [(w, z) for w in widths for z in zooms]:
                h = WIDTHS.get(w, 900)
                orients = [("portrait", round(w / zoom), round(h / zoom))]
                if w <= PHONE_MAX and not args.portrait_only:
                    orients.append(("landscape", round(h / zoom), round(w / zoom)))
                for orient, vw, vh in orients:
                    for scheme in schemes:
                        touch = w <= TOUCH_MAX
                        ctx = browser.new_context(
                            viewport={"width": vw, "height": vh},
                            color_scheme=scheme,
                            is_mobile=touch and engine == "chromium",
                            has_touch=touch,
                            device_scale_factor=args.dpr,
                        )
                        page = ctx.new_page()
                        page.goto(args.page_url, wait_until="load")
                        page.add_style_tag(content=FREEZE_CSS)
                        page.evaluate("document.fonts.ready")
                        page.wait_for_timeout(300)
                        page.evaluate(FREEZE_JS)
                        name = f"{engine}-{w}-{orient}-{scheme}" + (f"-zoom{round(zoom * 100)}" if zoom != 1 else "")
                        if not args.no_shots:
                            page.screenshot(path=str(out_dir / f"{name}.png"), full_page=True)
                        res = page.evaluate(CHECK_JS, {"touch": touch, "modal": False})
                        results.append({"engine": engine, "width": w, "zoom": zoom, "viewport": f"{vw}×{vh}",
                                        "orient": orient, "scheme": scheme, "state": "page", **res})

                        if not args.no_modal and touch:
                            page.evaluate("window.scrollTo(0,0)")
                            page.click("header [data-open-form]")
                            page.wait_for_timeout(900)  # дати модалці доанімуватися
                            page.evaluate(FREEZE_JS)
                            modal = page.evaluate("""() => {
                                const m = document.querySelector('#signup .pv-modal');
                                const r = m.getBoundingClientRect();
                                const before = m.scrollTop;
                                m.scrollTop = m.scrollHeight;
                                const sub = document.querySelector('#signup [type=submit]').getBoundingClientRect();
                                const ok = sub.bottom <= window.innerHeight + 1 && sub.top >= 0;
                                const x = document.querySelector('#signup [data-close-form]').getBoundingClientRect();
                                const rg = document.createRange(); rg.selectNodeContents(document.querySelector('#signup-form > div:first-child'));
                                const under = [...rg.getClientRects()].some(t => t.width > 1 && t.right > x.left - 2 && t.top < x.bottom && t.bottom > x.top);
                                const res = {fits: r.top >= -1 && r.bottom <= window.innerHeight + 1,
                                             scrollable: m.scrollHeight > m.clientHeight,
                                             submitReachable: ok, under, top: Math.round(r.top), bottom: Math.round(r.bottom)};
                                m.scrollTop = before;
                                return res;
                            }""")
                            mres = page.evaluate(CHECK_JS, {"touch": touch, "modal": True})
                            mres.pop("hscroll", None)
                            if not modal["fits"]:
                                mres.setdefault("modal", []).append(f"модалка не влазить: top {modal['top']}, bottom {modal['bottom']}, екран {vh}")
                            if modal["under"]:
                                mres.setdefault("modal", []).append("заголовок модалки заходить під «×»")
                            if not modal["submitReachable"]:
                                mres.setdefault("modal", []).append("кнопку «Надіслати» не видно навіть після прокрутки модалки")
                            if not args.no_shots:
                                page.screenshot(path=str(out_dir / f"{name}-modal.png"))
                            results.append({"engine": engine, "width": w, "zoom": zoom, "viewport": f"{vw}×{vh}",
                                            "orient": orient, "scheme": scheme, "state": "modal",
                                            "hscroll": None, **mres})
                        ctx.close()
                        print(".", end="", flush=True)
            browser.close()
    print()

    (out_dir / "report.json").write_text(json.dumps(results, ensure_ascii=False, indent=1))

    # Згрупований звіт: одна проблема -> перелік конфігурацій, де вона є
    kinds = [("hscroll", "Горизонтальний скрол"), ("overflow", "Елементи за краєм екрана"),
             ("contrast", "Низький контраст"), ("targets", "Замалі кнопки/посилання (< 44×44)"),
             ("inputs", "Поля вводу з шрифтом < 16px"), ("placeholder", "Обрізані плейсхолдери"),
             ("wrap", "Телефон / час розірвано на кілька рядків"), ("modal", "Модалка запису")]
    lines = ["# Звіт перевірки адаптивності", ""]
    total = 0
    for key, title in kinds:
        groups = defaultdict(list)
        details = defaultdict(list)
        for r in results:
            val = r.get(key)
            items = [val] if isinstance(val, str) else (val or [])
            for it in items:
                el, _, info = it.partition(" | ")
                groups[el].append(f"{r['engine']} {r['width']}{'' if r.get('zoom', 1) == 1 else ' @' + str(round(r['zoom'] * 100)) + '%'} {r['orient']} {r['scheme']}{' (модалка)' if r['state'] == 'modal' else ''}")
                if info and info not in details[el]:
                    details[el].append(info)
        lines.append(f"## {title}: {len(groups)}")
        for el, where in sorted(groups.items(), key=lambda kv: -len(kv[1])):
            info = "; ".join(details[el][:3]) + (" …" if len(details[el]) > 3 else "")
            shown = ", ".join(where[:6]) + (f" … ще {len(where) - 6}" if len(where) > 6 else "")
            lines.append(f"- {el}{': ' + info if info else ''}\n  - {shown}")
        lines.append("")
        total += len(groups)
    (out_dir / "report.md").write_text("\n".join(lines))
    print(f"Конфігурацій: {len(results)}. Унікальних проблем: {total}. Звіт: {out_dir / 'report.md'}")
    return 1 if total else 0


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default=str(ROOT / "tools" / "screens" / "latest"))
    ap.add_argument("--engines", default="chromium,webkit")
    ap.add_argument("--widths", default="")
    ap.add_argument("--schemes", default="light,dark")
    ap.add_argument("--dpr", type=float, default=1)
    ap.add_argument("--zoom", default="1", help="масштаб сторінки, напр. 1,1.15,1.25: CSS-ширина = ширина / масштаб")
    ap.add_argument("--portrait-only", action="store_true")
    ap.add_argument("--no-shots", action="store_true")
    ap.add_argument("--no-modal", action="store_true")
    ap.add_argument("--url", default="", help="адреса запущеного сайту; без неї роздаємо dist/")
    ap.add_argument("--page", default="/", help="шлях сторінки від кореня сайту")
    a = ap.parse_args()
    if a.url:
        a.page_url = a.url.rstrip("/") + a.page
        sys.exit(run(a))
    if not (ROOT / "dist" / "index.html").exists():
        sys.exit("Немає dist/index.html: спершу зберіть сайт (npm run build)")
    with serve(ROOT / "dist") as base:
        a.page_url = base.rstrip("/") + a.page
        sys.exit(run(a))
