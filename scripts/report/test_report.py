"""Тести звіту без мережі:  python -m unittest discover scripts/report"""

import datetime as dt
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(__file__))
import report  # noqa: E402

D = dt.date
LEADS = {"received": 6, "called": 6, "excursion": 3, "enrolled": 2, "refused": 0, "waiting": 0}
LIVE_OK = {"site_ok": True, "form_ok": True}
SITE_OK = {"checks": 1008, "failed_checks": 0, "incidents": 0, "downtime_minutes": 0, "down_now": False}
GOOGLE = {"status": "ok", "current": {"impressions": 340, "clicks": 27},
          "previous": {"impressions": 300, "clicks": 19},
          "queries": ["садочок теремки", "приватний садок пінгві", "садок park land"]}


class Response:
    def __init__(self, status=200, body=None, headers=None, text=""):
        self.status_code = status
        self._body = body
        self.headers = headers or {}
        self.text = text

    def json(self):
        return self._body

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")


class TextTest(unittest.TestCase):
    def test_plural(self):
        forms = ("показ", "покази", "показів")
        self.assertEqual([report.plural(n, *forms) for n in (1, 2, 5, 11, 12, 21, 22, 25, 111, 340)],
                         ["показ", "покази", "показів", "показів", "показів", "показ", "покази",
                          "показів", "показів", "показів"])

    def test_change(self):
        self.assertEqual(report.change(27, 19), "↑ 42%")
        self.assertEqual(report.change(10, 20), "↓ 50%")
        self.assertEqual(report.change(5, 5), "без змін")
        self.assertEqual(report.change(5, 0), "")

    def test_full_report_like_example(self):
        text = report.build_text(D(2026, 11, 30), D(2026, 12, 7), LEADS, GOOGLE, SITE_OK, LIVE_OK)
        self.assertEqual(text, "\n".join([
            "🐧 Тиждень у Пінгві (30 листопада – 6 грудня)",
            "📝 Заявок: 6 → зателефонували 6 → екскурсій 3 → записались 2 🎉",
            "👀 Google: 340 показів (↑ 13%), 27 переходів (↑ 42%)",
            "Найчастіше шукали: «садочок теремки», «приватний садок пінгві», «садок park land»",
            "✅ Сайт працює без збоїв",
        ]))

    def test_quiet_week_and_new_site(self):
        text = report.build_text(D(2026, 12, 28), D(2027, 1, 4),
                                 {**LEADS, "received": 0}, {"status": "no_data"}, SITE_OK, LIVE_OK)
        self.assertIn("(28 грудня 2026 – 3 січня 2027)", text)
        self.assertIn("📝 Цього тижня заявок не було", text)
        self.assertIn("Google ще знайомиться з сайтом", text)

    def test_waiting_and_refused(self):
        lines = report.funnel_lines({**LEADS, "enrolled": 0, "waiting": 1, "refused": 2})
        self.assertNotIn("🎉", lines[0])
        self.assertEqual(lines[1:], ["⏳ Ще чекають дзвінка: 1", "❌ Відмовились: 2"])

    def test_google_problems_are_human(self):
        for status in ("not_configured", "no_access", "error"):
            (line,) = report.google_lines({"status": status})
            self.assertTrue(line.startswith("👀 Google: "))
            self.assertNotRegex(line, r"HTTP|403|API|JSON")

    def test_site_lines(self):
        self.assertEqual(report.site_lines(SITE_OK, LIVE_OK), ["✅ Сайт працює без збоїв"])
        down = {**SITE_OK, "incidents": 2, "downtime_minutes": 40}
        self.assertEqual(report.site_lines(down, LIVE_OK), [
            "⚠️ За тиждень сайт не відкривався 2 рази, разом приблизно 40 хв",
            "✅ Зараз сайт і форма запису працюють",
        ])
        self.assertTrue(report.site_lines(SITE_OK, {"site_ok": False, "form_ok": False})[0].startswith("🔴 Сайт зараз"))
        self.assertIn("форма запису зараз не працює", report.site_lines(SITE_OK, {"site_ok": True, "form_ok": False})[0])
        self.assertEqual(report.site_lines(None, LIVE_OK), ["✅ Сайт і форма запису зараз працюють"])


class WeekTest(unittest.TestCase):
    def test_monday_morning_reports_previous_week(self):
        now = dt.datetime(2026, 12, 7, 9, 0, tzinfo=report.KYIV)
        self.assertEqual(report.last_week(now), (D(2026, 11, 30), D(2026, 12, 7)))

    def test_manual_run_midweek(self):
        now = dt.datetime(2026, 12, 10, 15, 0, tzinfo=report.KYIV)
        self.assertEqual(report.last_week(now), (D(2026, 11, 30), D(2026, 12, 7)))

    def test_kyiv_midnight(self):
        self.assertEqual(report.kyiv_midnight_ms(D(2026, 12, 7)),
                         int(dt.datetime(2026, 12, 6, 22, tzinfo=dt.timezone.utc).timestamp() * 1000))
        self.assertEqual(report.kyiv_midnight_ms(D(2026, 7, 6)),
                         int(dt.datetime(2026, 7, 5, 21, tzinfo=dt.timezone.utc).timestamp() * 1000))


class GoogleTest(unittest.TestCase):
    def session(self, responses):
        s = mock.Mock()
        s.post.side_effect = responses
        return s

    def test_stats_and_top_queries_by_impressions(self):
        s = self.session([
            Response(body={"rows": [{"clicks": 27, "impressions": 340}]}),
            Response(body={"rows": [{"clicks": 19, "impressions": 300}]}),
            Response(body={"rows": [
                {"keys": ["а"], "clicks": 5, "impressions": 10},
                {"keys": ["б"], "clicks": 1, "impressions": 90},
                {"keys": ["в"], "clicks": 0, "impressions": 50},
            ]}),
        ])
        g = report.google_stats(s, "sc-domain:pinhvi.com.ua", D(2026, 11, 30), D(2026, 12, 7))
        self.assertEqual(g["current"], {"clicks": 27, "impressions": 340})
        self.assertEqual(g["queries"], ["б", "в", "а"])
        url, = s.post.call_args_list[0].args
        self.assertIn("/sites/sc-domain%3Apinhvi.com.ua/searchAnalytics/query", url)
        body = s.post.call_args_list[0].kwargs["json"]
        self.assertEqual((body["startDate"], body["endDate"]), ("2026-11-30", "2026-12-06"))
        prev = s.post.call_args_list[1].kwargs["json"]
        self.assertEqual((prev["startDate"], prev["endDate"]), ("2026-11-23", "2026-11-29"))

    def test_new_site_without_rows(self):
        s = self.session([Response(body={}), Response(body={"rows": []})])
        self.assertEqual(report.google_stats(s, "p", D(2026, 11, 30), D(2026, 12, 7)), {"status": "no_data"})

    def test_no_access_and_errors_do_not_crash(self):
        with mock.patch.dict(os.environ, {"GSC_SERVICE_ACCOUNT_JSON": '{"x": 1}', "GSC_KEY_FILE": ""}):
            g = report.collect_google("p", D(2026, 11, 30), D(2026, 12, 7),
                                      make_session=lambda info: self.session([Response(403, text="denied")]))
            self.assertEqual(g, {"status": "no_access"})
            g = report.collect_google("p", D(2026, 11, 30), D(2026, 12, 7),
                                      make_session=lambda info: self.session([Response(500)]))
            self.assertEqual(g, {"status": "error"})
        with mock.patch.dict(os.environ, {"GSC_SERVICE_ACCOUNT_JSON": "", "GSC_KEY_FILE": ""}):
            self.assertEqual(report.collect_google("p", D(2026, 11, 30), D(2026, 12, 7)), {"status": "not_configured"})


class LiveCheckTest(unittest.TestCase):
    def test_site_and_form_ok(self):
        s = mock.Mock()
        s.get.return_value = Response(headers={"Content-Type": "text/html; charset=utf-8"},
                                      text='<form id="signup-form" data-endpoint="https://w.example">')
        s.options.return_value = Response(204, headers={"Access-Control-Allow-Origin": "https://pinhvi.com.ua"})
        self.assertEqual(report.live_check(s, "https://pinhvi.com.ua/"), {"site_ok": True, "form_ok": True})
        self.assertEqual(s.options.call_args.args, ("https://w.example",))
        self.assertEqual(s.options.call_args.kwargs["headers"]["Origin"], "https://pinhvi.com.ua")

    def test_form_missing_or_worker_down(self):
        s = mock.Mock()
        s.get.return_value = Response(headers={"Content-Type": "text/html"}, text="<html>")
        self.assertEqual(report.live_check(s, "u"), {"site_ok": True, "form_ok": False})
        s.get.return_value = Response(headers={"Content-Type": "text/html"}, text='data-endpoint="https://w"')
        s.options.return_value = Response(500)
        self.assertEqual(report.live_check(s, "u"), {"site_ok": True, "form_ok": False})

    def test_site_down(self):
        s = mock.Mock()
        s.get.side_effect = report.requests.ConnectionError("boom")
        self.assertEqual(report.live_check(s, "u"), {"site_ok": False, "form_ok": False})


class MainTest(unittest.TestCase):
    def test_requires_token_to_send(self):
        with mock.patch.dict(os.environ, {"REPORT_TOKEN": ""}):
            self.assertEqual(report.main([]), 1)


if __name__ == "__main__":
    unittest.main()
