#!/usr/bin/env python3
"""Щотижневий звіт «🐧 Тиждень у Пінгві» в Telegram-групу «Заявки Пінгві».

Збирає за минулий тиждень (Пн–Нд за Києвом):
  - воронку заявок із Worker (GET /report/summary, лише числа);
  - покази, переходи й запити з Google Search Console;
  - збої сайту за тиждень (Worker перевіряє його раз на 10 хвилин) і перевірку «зараз»:
    сайт відкривається, форма на місці, Worker форми відповідає;
  - «💡 Порада»: одна коротка порада від AI за цифрами тижня (POST /report/advice); якщо AI недоступний —
    звіт іде без неї.
Цифри Google зберігає у Worker (POST /report/gsc), щоб AI-помічник у Telegram міг на них відповідати.
Готовий текст надсилає через Worker (POST /report/send): токен бота живе лише в Cloudflare.

Змінні оточення (GitHub Secrets / локально):
  REPORT_TOKEN               — ключ до /report/* у Worker (обов'язковий)
  GSC_SERVICE_ACCOUNT_JSON   — вміст JSON-ключа сервісного акаунта Google
  GSC_KEY_FILE               — або шлях до цього файлу (зручно для локального запуску)
  WORKER_URL, SITE_URL, GSC_PROPERTY — мають типові значення нижче

Запуск:  python scripts/report/report.py [--dry-run] [--now 2026-12-07T09:00]
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import sys
from urllib.parse import quote
from zoneinfo import ZoneInfo

import requests

KYIV = ZoneInfo("Europe/Kyiv")
DEFAULT_WORKER_URL = "https://pinhvi-zayavky.pinhvi.workers.dev"
DEFAULT_SITE_URL = "https://pinhvi.com.ua/"
DEFAULT_GSC_PROPERTY = "sc-domain:pinhvi.com.ua"
SITE_ORIGIN = "https://pinhvi.com.ua"
GSC_SCOPE = "https://www.googleapis.com/auth/webmasters.readonly"
TIMEOUT = 30
ADVICE_TIMEOUT = 60
TOP_QUERIES = 5

MONTHS = ["січня", "лютого", "березня", "квітня", "травня", "червня",
          "липня", "серпня", "вересня", "жовтня", "листопада", "грудня"]
UA = {"User-Agent": "pinhvi-weekly-report/1.0"}


# ---------- дрібниці для тексту ----------

def plural(n: int, one: str, few: str, many: str) -> str:
    """1 показ, 2 покази, 5 показів."""
    n = abs(n)
    if n % 10 == 1 and n % 100 != 11:
        return one
    if 2 <= n % 10 <= 4 and not 12 <= n % 100 <= 14:
        return few
    return many


def number(n: int) -> str:
    """1 234 (з нерозривним пробілом)."""
    return f"{n:,}".replace(",", " ")


def change(current: float, previous: float) -> str:
    """«↑ 40%», «↓ 12%», «без змін» або порожньо, якщо минулого тижня був нуль."""
    if not previous:
        return ""
    pct = round((current - previous) / previous * 100)
    if pct > 0:
        return f"↑ {pct}%"
    if pct < 0:
        return f"↓ {abs(pct)}%"
    return "без змін"


def with_change(n: int, one: str, few: str, many: str, previous: int | None) -> str:
    text = f"{number(n)} {plural(n, one, few, many)}"
    delta = change(n, previous) if previous is not None else ""
    return f"{text} ({delta})" if delta else text


def date_range(start: dt.date, end_inclusive: dt.date) -> str:
    if start.year != end_inclusive.year:
        return (f"{start.day} {MONTHS[start.month - 1]} {start.year} – "
                f"{end_inclusive.day} {MONTHS[end_inclusive.month - 1]} {end_inclusive.year}")
    return f"{start.day} {MONTHS[start.month - 1]} – {end_inclusive.day} {MONTHS[end_inclusive.month - 1]}"


def duration(minutes: int) -> str:
    minutes = max(1, int(minutes))
    h, m = divmod(minutes, 60)
    if not h:
        return f"{m} хв"
    return f"{h} год {m} хв" if m else f"{h} год"


# ---------- тиждень ----------

def last_week(now: dt.datetime) -> tuple[dt.date, dt.date]:
    """Минулий повний тиждень за Києвом: (понеділок, наступний понеділок)."""
    today = now.astimezone(KYIV).date()
    this_monday = today - dt.timedelta(days=today.weekday())
    return this_monday - dt.timedelta(days=7), this_monday


def kyiv_midnight_ms(day: dt.date) -> int:
    return int(dt.datetime.combine(day, dt.time(0), KYIV).timestamp() * 1000)


# ---------- Worker ----------

def fetch_summary(session, worker_url: str, token: str, start: dt.date, end: dt.date) -> dict:
    r = session.get(
        f"{worker_url.rstrip('/')}/report/summary",
        params={"from": kyiv_midnight_ms(start), "to": kyiv_midnight_ms(end)},
        headers={"Authorization": f"Bearer {token}", **UA},
        timeout=TIMEOUT,
    )
    r.raise_for_status()
    body = r.json()
    if not body.get("ok"):
        raise RuntimeError(f"Worker відповів: {body}")
    return body


def send_report(session, worker_url: str, token: str, text: str) -> None:
    r = session.post(
        f"{worker_url.rstrip('/')}/report/send",
        json={"text": text},
        headers={"Authorization": f"Bearer {token}", **UA},
        timeout=TIMEOUT,
    )
    if r.status_code != 200:
        raise RuntimeError(f"Worker не надіслав звіт: HTTP {r.status_code} {r.text[:200]}")


def save_google(session, worker_url: str, token: str, start: dt.date, google: dict) -> None:
    """Зберігає покази й переходи за тиждень (і попередній) у D1 для помічника. Помилка не зупиняє звіт."""
    if google.get("status") != "ok":
        return
    weeks = [
        {"week_start": start.isoformat(), **google["current"], "queries": google["queries"]},
        {"week_start": (start - dt.timedelta(days=7)).isoformat(), **google["previous"]},
    ]
    try:
        r = session.post(f"{worker_url.rstrip('/')}/report/gsc", json={"weeks": weeks},
                         headers={"Authorization": f"Bearer {token}", **UA}, timeout=TIMEOUT)
        if r.status_code != 200:
            print(f"Worker: статистику Google не збережено: HTTP {r.status_code}", file=sys.stderr)
    except requests.RequestException as e:
        print(f"Worker: статистику Google не збережено: {type(e).__name__}", file=sys.stderr)


def fetch_advice(session, worker_url: str, token: str, start: dt.date, end: dt.date,
                 leads: dict, google: dict) -> str | None:
    """Порада від AI за цифрами тижня або None (AI недоступний, ліміт, помилка) — звіт тоді йде без неї."""
    body = {"week": date_range(start, end - dt.timedelta(days=1)), "leads": leads}
    if google.get("status") == "ok":
        body["google"] = {
            "impressions": google["current"]["impressions"], "clicks": google["current"]["clicks"],
            "impressions_prev": google["previous"]["impressions"], "clicks_prev": google["previous"]["clicks"],
            "queries": google["queries"],
        }
    try:
        r = session.post(f"{worker_url.rstrip('/')}/report/advice", json=body,
                         headers={"Authorization": f"Bearer {token}", **UA}, timeout=ADVICE_TIMEOUT)
        data = r.json() if r.status_code == 200 else {}
    except (requests.RequestException, ValueError) as e:
        print(f"Порада: {type(e).__name__}", file=sys.stderr)
        return None
    advice = data.get("advice") if isinstance(data, dict) and data.get("ok") else None
    if not isinstance(advice, str) or not advice.strip():
        print("Порада: цього разу без поради", file=sys.stderr)
        return None
    return advice.strip()


# ---------- Google Search Console ----------

def load_gsc_credentials() -> dict | None:
    raw = os.environ.get("GSC_SERVICE_ACCOUNT_JSON", "").strip()
    if raw:
        return json.loads(raw)
    path = os.environ.get("GSC_KEY_FILE", "").strip()
    if path:
        with open(os.path.expanduser(path), encoding="utf-8") as f:
            return json.load(f)
    return None


def gsc_session(info: dict):
    from google.auth.transport.requests import AuthorizedSession
    from google.oauth2 import service_account

    creds = service_account.Credentials.from_service_account_info(info, scopes=[GSC_SCOPE])
    return AuthorizedSession(creds)


class GoogleAccessError(Exception):
    pass


def gsc_query(session, prop: str, start: dt.date, end_inclusive: dt.date, dimensions=None, row_limit=None) -> list:
    body = {
        "startDate": start.isoformat(),
        "endDate": end_inclusive.isoformat(),
        "type": "web",
        "dataState": "all",  # включно зі свіжими днями: інакше неділя ще не встигла б потрапити
    }
    if dimensions:
        body["dimensions"] = dimensions
    if row_limit:
        body["rowLimit"] = row_limit
    url = f"https://searchconsole.googleapis.com/webmasters/v3/sites/{quote(prop, safe='')}/searchAnalytics/query"
    r = session.post(url, json=body, timeout=TIMEOUT)
    if r.status_code in (401, 403, 404):
        raise GoogleAccessError(f"HTTP {r.status_code}: {r.text[:300]}")
    r.raise_for_status()
    return r.json().get("rows", [])


def totals(rows: list) -> dict:
    row = rows[0] if rows else {}
    return {"clicks": int(row.get("clicks", 0)), "impressions": int(row.get("impressions", 0))}


def google_stats(session, prop: str, start: dt.date, end: dt.date) -> dict:
    """Покази й переходи за тиждень, попередній тиждень і найчастіші запити."""
    last = end - dt.timedelta(days=1)
    current = totals(gsc_query(session, prop, start, last))
    previous = totals(gsc_query(session, prop, start - dt.timedelta(days=7), start - dt.timedelta(days=1)))
    if not current["impressions"] and not previous["impressions"]:
        return {"status": "no_data"}
    rows = gsc_query(session, prop, start, last, dimensions=["query"], row_limit=25)
    rows.sort(key=lambda r: (-r.get("impressions", 0), -r.get("clicks", 0)))
    queries = [r["keys"][0] for r in rows if r.get("keys")][:TOP_QUERIES]
    return {"status": "ok", "current": current, "previous": previous, "queries": queries}


def collect_google(prop: str, start: dt.date, end: dt.date, make_session=gsc_session) -> dict:
    try:
        info = load_gsc_credentials()
    except (OSError, ValueError) as e:
        print(f"Google: не вдалося прочитати ключ сервісного акаунта: {e}", file=sys.stderr)
        return {"status": "not_configured"}
    if not info:
        print("Google: ключ не задано (GSC_SERVICE_ACCOUNT_JSON або GSC_KEY_FILE)", file=sys.stderr)
        return {"status": "not_configured"}
    try:
        return google_stats(make_session(info), prop, start, end)
    except GoogleAccessError as e:
        print(f"Google: немає доступу до {prop}: {e}", file=sys.stderr)
        return {"status": "no_access"}
    except Exception as e:  # noqa: BLE001 — звіт не має падати через Google
        print(f"Google: помилка: {type(e).__name__}: {e}", file=sys.stderr)
        return {"status": "error"}


# ---------- перевірка сайту зараз ----------

ENDPOINT_RE = re.compile(r'data-endpoint="([^"]+)"')


def live_check(session, site_url: str) -> dict:
    """Сайт відкривається? Форма на сторінці? Worker форми відповідає на перевірочний запит (без заявки)?"""
    result = {"site_ok": False, "form_ok": False}
    try:
        r = session.get(site_url, headers=UA, timeout=TIMEOUT)
        result["site_ok"] = r.status_code == 200 and "text/html" in r.headers.get("Content-Type", "")
        html = r.text if result["site_ok"] else ""
    except requests.RequestException as e:
        print(f"Сайт: {type(e).__name__}: {e}", file=sys.stderr)
        return result
    match = ENDPOINT_RE.search(html)
    if not match:
        print("Сайт: на сторінці не знайдено форми з data-endpoint", file=sys.stderr)
        return result
    try:
        r = session.options(match.group(1), headers={
            **UA,
            "Origin": SITE_ORIGIN,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        }, timeout=TIMEOUT)
        result["form_ok"] = r.status_code == 204 and r.headers.get("Access-Control-Allow-Origin") == SITE_ORIGIN
        if not result["form_ok"]:
            print(f"Форма: Worker відповів HTTP {r.status_code}", file=sys.stderr)
    except requests.RequestException as e:
        print(f"Форма: {type(e).__name__}: {e}", file=sys.stderr)
    return result


# ---------- текст ----------

def funnel_lines(leads: dict | None) -> list[str]:
    if leads is None:
        return ["📝 Заявки: цього разу не вдалося отримати дані"]
    if not leads["received"]:
        return ["📝 Цього тижня заявок не було"]
    line = (f"📝 Заявок: {leads['received']} → зателефонували {leads['called']} → "
            f"екскурсій {leads['excursion']} → записались {leads['enrolled']}")
    if leads["enrolled"]:
        line += " 🎉"
    lines = [line]
    if leads.get("waiting"):
        lines.append(f"⏳ Ще чекають дзвінка: {leads['waiting']}")
    if leads.get("refused"):
        lines.append(f"❌ Відмовились: {leads['refused']}")
    return lines


def google_lines(google: dict) -> list[str]:
    status = google["status"]
    if status == "not_configured":
        return ["👀 Google: статистику ще не підключено"]
    if status == "no_access":
        return ["👀 Google: статистика поки недоступна, потрібно налаштувати доступ"]
    if status == "error":
        return ["👀 Google: цього разу не вдалося отримати статистику"]
    if status == "no_data":
        return ["👀 Google: даних поки немає. Google ще знайомиться з сайтом, для нового сайту це нормально"]
    cur, prev = google["current"], google["previous"]
    lines = ["👀 Google: "
             + with_change(cur["impressions"], "показ", "покази", "показів", prev["impressions"]) + ", "
             + with_change(cur["clicks"], "перехід", "переходи", "переходів", prev["clicks"])]
    if google["queries"]:
        lines.append("Найчастіше шукали: " + ", ".join(f"«{q}»" for q in google["queries"]))
    return lines


def site_lines(site: dict | None, live: dict) -> list[str]:
    lines = []
    if site and site.get("incidents"):
        n = site["incidents"]
        lines.append(f"⚠️ За тиждень сайт не відкривався {n} {plural(n, 'раз', 'рази', 'разів')}, "
                     f"разом приблизно {duration(site['downtime_minutes'])}")
    if not live["site_ok"]:
        lines.append("🔴 Сайт зараз не відкривається. Повідомте, будь ласка, того, хто підтримує сайт")
    elif not live["form_ok"]:
        lines.append("🔴 Сайт відкривається, але форма запису зараз не працює. "
                     "Повідомте, будь ласка, того, хто підтримує сайт")
    elif lines:
        lines.append("✅ Зараз сайт і форма запису працюють")
    elif site and site.get("checks"):
        lines.append("✅ Сайт працює без збоїв")
    else:
        lines.append("✅ Сайт і форма запису зараз працюють")
    return lines


def build_text(start: dt.date, end: dt.date, leads: dict | None, google: dict, site: dict | None, live: dict,
               advice: str | None = None) -> str:
    header = f"🐧 Тиждень у Пінгві ({date_range(start, end - dt.timedelta(days=1))})"
    lines = [header, *funnel_lines(leads), *google_lines(google), *site_lines(site, live)]
    if advice:
        lines.append(f"💡 Порада: {advice}")
    return "\n".join(lines)


# ---------- запуск ----------

def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Щотижневий звіт «Тиждень у Пінгві»")
    parser.add_argument("--dry-run", action="store_true", help="лише показати текст, нічого не надсилати")
    parser.add_argument("--now", help="уявний «зараз» за Києвом, напр. 2026-12-07T09:00 (для перевірки)")
    args = parser.parse_args(argv)

    now = dt.datetime.fromisoformat(args.now).replace(tzinfo=KYIV) if args.now else dt.datetime.now(KYIV)
    start, end = last_week(now)
    worker_url = os.environ.get("WORKER_URL", "").strip() or DEFAULT_WORKER_URL
    site_url = os.environ.get("SITE_URL", "").strip() or DEFAULT_SITE_URL
    prop = os.environ.get("GSC_PROPERTY", "").strip() or DEFAULT_GSC_PROPERTY
    token = os.environ.get("REPORT_TOKEN", "").strip()
    if not token and not args.dry_run:
        print("Немає REPORT_TOKEN: без нього звіт не надіслати.", file=sys.stderr)
        return 1

    session = requests.Session()
    summary = None
    if token:
        try:
            summary = fetch_summary(session, worker_url, token, start, end)
        except Exception as e:  # noqa: BLE001
            print(f"Worker: не вдалося отримати дані: {type(e).__name__}: {e}", file=sys.stderr)

    google = collect_google(prop, start, end)
    advice = None
    if token:
        if not args.dry_run:
            save_google(session, worker_url, token, start, google)
        if summary:
            advice = fetch_advice(session, worker_url, token, start, end, summary["leads"], google)

    text = build_text(
        start, end,
        summary["leads"] if summary else None,
        google,
        summary["site"] if summary else None,
        live_check(session, site_url),
        advice,
    )
    print(text)

    if args.dry_run:
        print("\n(--dry-run: у групу нічого не надіслано)")
        return 0
    try:
        send_report(session, worker_url, token, text)
    except Exception as e:  # noqa: BLE001
        print(f"Не вдалося надіслати звіт: {e}", file=sys.stderr)
        return 1
    print("\nЗвіт надіслано в групу.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
