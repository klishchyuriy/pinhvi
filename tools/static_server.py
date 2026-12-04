"""Маленький статичний сервер у фоновому потоці: роздає теку (напр. dist/) для Playwright-скриптів.

fetch('/data/photos.json') і абсолютні шляхи /assets/… не працюють через file://, тому сайт
перевіряємо лише через HTTP.
"""
import contextlib
import functools
import http.server
import threading


class _Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


@contextlib.contextmanager
def serve(directory, port=0):
    """with serve('dist') as url: ...  → url виду http://127.0.0.1:12345/"""
    handler = functools.partial(_Quiet, directory=str(directory))
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    try:
        yield f"http://127.0.0.1:{httpd.server_address[1]}/"
    finally:
        httpd.shutdown()
        httpd.server_close()
