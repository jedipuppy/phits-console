"""送り元の確認のテスト。サーバを空きポートで実際に動かして要求を送る（PHITS は動かさない）。"""

import contextlib
import http.client
import io
import json
import socket
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import server  # noqa: E402
from phitscon import guard, jobs  # noqa: E402
from phitscon.config import CFG  # noqa: E402

SAMPLE = json.loads((ROOT / "tests" / "sample_project.json").read_text(encoding="utf-8"))
JSON = "application/json"


class ServerCase(unittest.TestCase):
    bind = "127.0.0.1"

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        runs = Path(tmp.name)
        for k, v in (("RUNS", runs), ("STATE", runs / ".console"),
                     ("GEOM", runs / ".geomcheck"), ("COMPARE", runs / ".compare")):
            p = mock.patch.object(jobs, k, v)      # 手元の runs/ には触らない
            p.start()
            self.addCleanup(p.stop)
        p = mock.patch.object(jobs, "start_raw_run", return_value={"name": "x"})
        self.start = p.start()
        self.addCleanup(p.stop)
        self.log = io.StringIO()
        err = contextlib.redirect_stderr(self.log)
        err.__enter__()
        self.addCleanup(err.__exit__, None, None, None)
        try:
            self.srv = server.Server(self.bind, 0)
        except OSError as e:
            self.skipTest(f"{self.bind} で待ち受けられません: {e}")
        self.port = self.srv.server_address[1]
        th = threading.Thread(target=self.srv.serve_forever, daemon=True)
        th.start()
        self.addCleanup(th.join)
        self.addCleanup(self.srv.server_close)
        self.addCleanup(self.srv.shutdown)

    def send(self, method, path, host=None, origin=None, ctype=None, body=None):
        c = http.client.HTTPConnection(self.bind, self.port, timeout=20)
        self.addCleanup(c.close)
        c.putrequest(method, path, skip_host=True)
        if host != "":
            c.putheader("Host", host or f"localhost:{self.port}")
        if origin is not None:
            c.putheader("Origin", origin)
        if ctype:
            c.putheader("Content-Type", ctype)
        raw = json.dumps(body).encode("utf-8") if body is not None else b""
        if method == "POST":
            c.putheader("Content-Length", str(len(raw)))
        c.endheaders(raw)
        r = c.getresponse()
        return r.status, r.headers, r.read()

    def run_inp(self, **kw):
        return self.send("POST", "/api/runs", body={"name": "x", "inp": "[ Title ]\n"}, **kw)[0]


class TestOwnPage(ServerCase):
    def test_page_and_assets(self):
        for path in ("/", "/plan.html", "/assets/app.js", "/api/schema", "/api/runs"):
            with self.subTest(path=path):
                self.assertEqual(self.send("GET", path)[0], 200)

    def test_loopback_names(self):
        for name in ("localhost", "127.0.0.1", "[::1]", "LOCALHOST"):
            with self.subTest(name=name):
                h = f"{name}:{self.port}"
                self.assertEqual(self.run_inp(host=h, origin=f"http://{h}", ctype=JSON), 201)

    def test_preview(self):
        st, _, raw = self.send("POST", "/api/preview", origin=f"http://localhost:{self.port}",
                               ctype="application/json; charset=utf-8", body={"project": SAMPLE})
        self.assertEqual(st, 200)
        self.assertTrue(json.loads(raw)["ok"])

    def test_client_without_origin(self):
        self.assertEqual(self.run_inp(ctype=JSON), 201)      # curl や自作スクリプト

    def test_forwarded_port(self):
        self.assertEqual(self.run_inp(host="localhost:9000", origin="http://localhost:9000",
                                      ctype=JSON), 201)


class TestOtherSite(ServerCase):
    def test_other_origins(self):
        for o in ("https://evil.example", "null", "", "http://localhost", "http://localhost:3000",
                  f"https://localhost:{self.port}", f"http://127.0.0.1:{self.port}",
                  f"http://localhost:{self.port}.evil.example"):
            with self.subTest(origin=o):
                self.assertEqual(self.run_inp(origin=o, ctype=JSON), 403)
                self.assertEqual(self.send("GET", "/api/runs", origin=o)[0], 403)
        self.start.assert_not_called()
        self.assertIn("断りました", self.log.getvalue())

    def test_dns_rebinding(self):
        for h in ("evil.example", "localhost.evil.example", "127.0.0.1.evil.example"):
            with self.subTest(host=h):
                h = f"{h}:{self.port}"
                self.assertEqual(self.send("GET", "/api/runs", host=h)[0], 403)
                self.assertEqual(self.run_inp(host=h, origin=f"http://{h}", ctype=JSON), 403)
        self.assertEqual(self.send("GET", "/api/runs", host="")[0], 403)
        self.start.assert_not_called()

    def test_simple_posts(self):
        for ct in (None, "text/plain", "application/x-www-form-urlencoded", "multipart/form-data",
                   "text/plain; application/json"):
            with self.subTest(ctype=ct):
                self.assertEqual(self.run_inp(ctype=ct), 415)
        self.start.assert_not_called()

    def test_preflight_gives_no_permission(self):
        st, h, _ = self.send("OPTIONS", "/api/runs", origin="https://evil.example")
        self.assertGreaterEqual(st, 400)
        self.assertIsNone(h["Access-Control-Allow-Origin"])

    def test_response_headers(self):
        _, h, _ = self.send("GET", "/")
        self.assertIsNone(h["Access-Control-Allow-Origin"])
        self.assertEqual(h["Cross-Origin-Resource-Policy"], "same-origin")
        self.assertEqual(h["X-Frame-Options"], "DENY")


class TestLan(ServerCase):
    # 実際に LAN へは出さない（Windows のファイアウォールの確認が出るため）。Host の名前だけ変えて試す
    def test_names(self):
        me = socket.gethostname()
        with mock.patch.dict(CFG, allowed_hosts=["phits.example.lan"]):
            for name in ("192.168.1.20", "0.0.0.0", me, me + ".local", "phits.example.lan"):
                with self.subTest(name=name):
                    h = f"{name}:{self.port}"
                    self.assertEqual(self.run_inp(host=h, origin=f"http://{h}", ctype=JSON), 201)
        self.assertEqual(self.run_inp(host=f"phits.example.lan:{self.port}", ctype=JSON), 403)

    def test_configured_host_name(self):
        ok = {"Host": "phits.example.lan:8766"}
        self.assertIsNone(guard.refusal("GET", ok, "phits.example.lan"))
        self.assertIsNotNone(guard.refusal("GET", ok, "0.0.0.0"))


class TestIPv6(ServerCase):
    bind = "::1"

    def test_ipv6(self):
        h = f"[::1]:{self.port}"
        self.assertEqual(self.run_inp(host=h, origin=f"http://{h}", ctype=JSON), 201)


if __name__ == "__main__":
    unittest.main()
