"""起動のテスト。同じポートで 2 つ動かないことと、止めたらすぐ起動し直せることを確かめる。"""

import contextlib
import io
import os
import socket
import sys
import threading
import unittest
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import server  # noqa: E402

HOST = "127.0.0.1"


class StartCase(unittest.TestCase):
    def start(self, port=0):
        srv = server.Server(HOST, port)
        th = threading.Thread(target=srv.serve_forever, daemon=True)
        th.start()
        stopped = []

        def stop():
            if not stopped:
                stopped.append(1)
                srv.shutdown()
                srv.server_close()
                th.join()
        self.addCleanup(stop)
        return srv.server_address[1], stop

    def refused(self, port):
        """起動が断られることを確かめ、表示された案内を返す。"""
        err = io.StringIO()
        with contextlib.redirect_stderr(err), self.assertRaises(SystemExit) as cm:
            server.open_server(HOST, port).server_close()
        self.assertEqual(cm.exception.code, 1)
        return err.getvalue()

    def get(self, port):
        with contextlib.redirect_stderr(io.StringIO()):
            return urllib.request.urlopen(f"http://{HOST}:{port}/", timeout=20).read()

    def test_second_console_is_refused(self):
        port, _ = self.start()
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertTrue(server.console_running(HOST, port))
        msg = self.refused(port)
        self.assertIn("もう動いています", msg)
        self.assertIn(f"http://localhost:{port}", msg)
        self.assertIn(b"PHITS", self.get(port))          # 先に動いていたほうは、そのまま使える

    def test_port_used_by_another_program(self):
        with socket.socket() as s:
            if os.name == "nt":      # 前の版のコンソールと同じ、共有できる設定のプログラム
                s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            s.bind((HOST, 0))
            s.listen(5)
            port = s.getsockname()[1]
            t = threading.Thread(target=lambda: s.accept()[0].close(), daemon=True)
            t.start()
            msg = self.refused(port)
            t.join(10)
        self.assertIn(f"ポート {port} は使えません", msg)
        self.assertIn("python server.py 8800", msg)

    def test_many_connections_at_once(self):
        srv = server.Server(HOST, 0)          # まだ応えない状態で、続けてつなぐ
        self.addCleanup(srv.server_close)
        for _ in range(40):
            s = socket.socket()
            self.addCleanup(s.close)
            s.settimeout(5)
            s.connect(srv.server_address)

    def test_restart_right_after_stop(self):
        port, stop = self.start()
        for _ in range(5):
            self.get(port)
        stop()
        port2, _ = self.start(port)
        self.assertEqual(port2, port)
        self.assertIn(b"PHITS", self.get(port))


if __name__ == "__main__":
    unittest.main()
