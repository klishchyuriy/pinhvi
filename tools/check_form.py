#!/usr/bin/env python3
"""Перевіряє форму запису на зібраному сайті (dist/) і, для порівняння, на старій версії з git.

На справжній Cloudflare Worker нічого не надсилається: запит до адреси з data-endpoint
перехоплює Playwright і відповідає сам. Перевіряємо:
  * кнопка в групі відкриває модалку з вибраною групою, кнопка в шапці — без групи;
  * під час надсилання кнопка неактивна з текстом «Надсилаємо…»;
  * у запиті ті самі поля, що й у старій версії (parent, phone, child, group, time, comment, website);
  * {"ok":true} → екран «Дякуємо!», форма очищена; помилка 500 → #signup-error, дані лишаються;
  * короткий номер не надсилається; Escape закриває модалку;
  * модалка відкривається й зі сторінки /novyny/.

    npm run build
    tools/.venv/bin/python tools/check_form.py
"""
import argparse
import pathlib
import subprocess
import sys
import tempfile

from playwright.sync_api import sync_playwright

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from static_server import serve  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parent.parent
FILL = {"parent": "Тест Перевірка", "phone": "+380 67 123 45 67", "child": "Тестик, 3 роки", "comment": "Автотест форми, не телефонувати"}


def run_checks(pw, engine, base, news=True):
    errors, log = [], []
    def ok(cond, msg):
        (log if cond else errors).append(msg)

    browser = getattr(pw, engine).launch()
    page = browser.new_page(viewport={"width": 390, "height": 844}, has_touch=True)
    page.goto(base, wait_until="load")
    endpoint = page.get_attribute("#signup-form", "data-endpoint")
    ok(endpoint == "https://pinhvi-zayavky.pinhvi.workers.dev", f"data-endpoint = {endpoint}")

    sent, mode = [], {"status": 200, "body": '{"ok":true}', "delay": 600}
    def handle(route):
        req = route.request
        sent.append({"method": req.method, "headers": req.headers, "body": req.post_data or ""})
        page.wait_for_timeout(mode["delay"])
        route.fulfill(status=mode["status"], content_type="application/json", body=mode["body"],
                      headers={"Access-Control-Allow-Origin": "*"})
    page.route(endpoint + "**", handle)

    # 1. Кнопка «Записатися в старшу» → модалка з групою «Старша»
    page.click('[data-open-form="Старша"]')
    ok(page.is_visible("#signup"), "модалка відкрилась із кнопки групи")
    ok(page.input_value('input[name="group"]') == "Старша", "група «Старша» вибрана")
    ok(page.get_attribute('[data-group="Старша"]', "aria-pressed") == "true", "пігулка «Старша» натиснута")

    # 2. Короткий номер не відправляється
    page.fill('input[name="parent"]', FILL["parent"])
    page.fill('input[name="phone"]', "123")
    page.click('#signup-form button[type="submit"]')
    page.wait_for_timeout(300)
    ok(not sent, "короткий номер не надіслано")

    # 3. Помилка сервера → #signup-error, дані лишаються
    for k, v in FILL.items():
        page.fill(f'[name="{k}"]', v)
    page.click('[data-time="Вдень"]')
    mode.update(status=500, body='{"ok":false}', delay=100)
    page.click('#signup-form button[type="submit"]')
    page.wait_for_selector("#signup-error", state="visible", timeout=5000)
    ok(page.is_visible("#signup-error"), "помилка 500 → показано #signup-error")
    ok(page.input_value('input[name="phone"]') == FILL["phone"], "після помилки дані лишились")

    # 4. Успіх: «Надсилаємо…» під час запиту, потім «Дякуємо!»
    mode.update(status=200, body='{"ok":true}', delay=800)
    page.click('#signup-form button[type="submit"]')
    page.wait_for_timeout(250)
    btn = page.locator('#signup-form button[type="submit"]')
    ok(btn.is_disabled() and "Надсилаємо" in btn.inner_text(), "під час надсилання кнопка неактивна, «Надсилаємо…»")
    page.wait_for_selector("#signup-done", state="visible", timeout=5000)
    ok(page.is_visible("#signup-done"), "успіх → екран «Дякуємо!»")
    ok(page.input_value('input[name="phone"]') == "" and page.input_value('input[name="group"]') == "", "форма очищена")
    ok(not btn.is_disabled(), "кнопка знову активна")

    # 5. Escape закриває модалку
    page.keyboard.press("Escape")
    page.wait_for_timeout(400)
    ok(not page.is_visible("#signup"), "Escape закриває модалку")

    # 6. Кнопка в шапці відкриває форму без групи
    page.click('header [data-open-form]')
    ok(page.is_visible("#signup-form-wrap"), "кнопка в шапці відкриває форму")

    last = sent[-1] if sent else {"body": "", "headers": {}, "method": ""}
    ok(len(sent) == 2 and last["method"] == "POST", f"запитів до воркера: {len(sent)} (POST)")
    ok("multipart/form-data" in last["headers"].get("content-type", ""), "тіло — FormData (multipart)")
    ok(last["headers"].get("accept") == "application/json", "Accept: application/json")
    fields = {}
    for part in last["body"].split("Content-Disposition: form-data; ")[1:]:
        name = part.split('"')[1]
        fields[name] = part.split("\r\n\r\n", 1)[1].split("\r\n--", 1)[0]
    ok(fields.get("website", None) == "", "honeypot website порожній")

    # 7. Сторінка /novyny/: модалка з шапки
    if news:
        page.goto(base.rstrip("/") + "/novyny/", wait_until="load")
        page.click('header [data-open-form]')
        ok(page.is_visible("#signup"), "/novyny/: модалка відкривається з шапки")
    browser.close()
    return errors, log, fields


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--old-rev", default="ab31975", help="версія до Astro, з якою порівнюємо поля запиту")
    ap.add_argument("--engines", default="chromium,webkit")
    args = ap.parse_args()
    bad = False
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        tar = subprocess.run(["git", "archive", args.old_rev, "index.html", "assets", "data"], cwd=ROOT, capture_output=True, check=True).stdout
        subprocess.run(["tar", "-x", "-C", tmp], input=tar, check=True)
        with serve(tmp) as old_url, serve(ROOT / "dist") as new_url:
            for engine in args.engines.split(","):
                _, _, old_fields = run_checks(pw, engine, old_url, news=False)
                errors, log, new_fields = run_checks(pw, engine, new_url)
                if old_fields != new_fields:
                    errors.append(f"поля запиту відрізняються від старої версії: {old_fields} → {new_fields}")
                else:
                    log.append(f"поля запиту як у старій версії: {sorted(new_fields)}")
                print(f"== {engine}")
                for m in log:
                    print("  ✅", m)
                for m in errors:
                    print("  ❌", m)
                bad |= bool(errors)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
