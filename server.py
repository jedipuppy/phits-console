#!/usr/bin/env python3
"""
PHITS Simulation Console — ローカル API サーバ

    python server.py            → ブラウザで http://localhost:8766
    python server.py 8800       （ポート指定）

Python 3.8+ の標準ライブラリだけで動く。matplotlib の図と eps の回転には
numpy / matplotlib / Pillow の入った Python が要る（config.json の plot_python）。
既定では 127.0.0.1 にしかバインドしない。認証が無いので LAN に公開しないこと。
ほかのサイトのページからの要求は phitscon/guard.py で断る。
"""

import errno
import http.client
import json
import os
import re
import socket
import subprocess
import sys
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from phitscon import __version__, guard, inpgen, jobs, rawinp
from phitscon.config import CFG, ROOT
from phitscon.materials import public_library
from phitscon.util import BadRequest

STATIC = ROOT / "static"

MIME = {".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
        ".js": "application/javascript; charset=utf-8", ".png": "image/png",
        ".pdf": "application/pdf", ".svg": "image/svg+xml", ".eps": "application/postscript",
        ".csv": "text/csv; charset=utf-8", ".json": "application/json; charset=utf-8",
        ".out": "text/plain; charset=utf-8", ".inp": "text/plain; charset=utf-8",
        ".txt": "text/plain; charset=utf-8", ".log": "text/plain; charset=utf-8",
        ".ico": "image/x-icon", ".zip": "application/zip"}


class Handler(BaseHTTPRequestHandler):
    server_version = f"phitscon/{__version__}"

    def log_message(self, fmt, *args):
        quiet = (self.path.startswith("/assets/") or self.path in ("/api/runs", "/api/env")
                 or "/log?" in self.path or self.path in ("/api/preview", "/api/inp/check"))
        if not quiet:
            sys.stderr.write("%s  %s %s\n" % (datetime.now().strftime("%H:%M:%S"),
                                              self.command, self.path))

    # ---- 送信
    def _headers(self, code, ctype, length, extra=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(length))
        # ほかのサイトのページから、画像などとして読み込む・枠に埋め込むのを防ぐ
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()

    def send_json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self._headers(code, "application/json; charset=utf-8", len(body), {"Cache-Control": "no-store"})
        self.wfile.write(body)

    def send_raw_json(self, raw):
        self._headers(200, "application/json; charset=utf-8", len(raw), {"Cache-Control": "no-cache"})
        self.wfile.write(raw)

    def send_file(self, path, download_as=None, cache="no-cache"):
        path = Path(path)
        if not path.is_file():
            return self.send_json({"error": "not found"}, 404)
        data = path.read_bytes()
        extra = {"Cache-Control": cache}
        if download_as:
            extra["Content-Disposition"] = f'attachment; filename="{download_as}"'
        self._headers(200, MIME.get(path.suffix.lower(), "application/octet-stream"), len(data), extra)
        self.wfile.write(data)

    def read_body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n < 0:
            raise BadRequest("Content-Length が不正です")
        if n > 20 * 1024 * 1024:
            raise BadRequest("リクエストが大きすぎます")
        raw = self.rfile.read(n) if n else b""
        if not raw:
            return {}
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            raise BadRequest("JSON として読めません")

    def _static(self, base, rel):
        target = (base / rel).resolve()
        if base.resolve() not in target.parents:
            return self.send_json({"error": "forbidden"}, 403)
        return self.send_file(target)

    def refused(self):
        """送り元を確かめ、断ったら True。"""
        r = guard.refusal(self.command, self.headers, self.server.bind_host)
        if not r:
            return False
        code, why = r
        try:      # 本文を読み残して閉じると、相手に理由が届かないことがある
            self.read_body()
        except (BadRequest, ValueError):
            pass
        sys.stderr.write("%s  断りました: %s（Host=%r Origin=%r）\n" % (
            datetime.now().strftime("%H:%M:%S"), why,
            self.headers.get("Host"), self.headers.get("Origin")))
        self.send_json({"error": why}, code)
        return True

    # ---- ルーティング
    def do_GET(self):
        if self.refused():
            return
        u = urlparse(self.path)
        p, q = unquote(u.path), parse_qs(u.query)
        try:
            if p in ("/", "/index.html"):
                return self.send_file(STATIC / "index.html")
            if p == "/plan.html":
                return self.send_file(ROOT / "plan.html")
            if p.startswith("/assets/"):
                return self._static(STATIC / "assets", p[len("/assets/"):])
            if p == "/api/env":
                return self.send_json(jobs.env_info())
            if p == "/api/schema":
                s = inpgen.schema()
                s["materials"] = public_library()
                return self.send_json(s)
            if p == "/api/presets":
                return self.send_json({"presets": jobs.load_presets()})
            if p == "/api/runs":
                return self.send_json({"runs": jobs.list_runs(), "running": sorted(jobs.RUNNING),
                                       "queued": list(jobs.QUEUE)})
            m = re.match(r"^/api/runs/([^/]+)/log$", p)
            if m:
                return self.send_json(jobs.read_log(m.group(1), q.get("offset", ["0"])[0]))
            m = re.match(r"^/api/runs/([^/]+)/inp$", p)
            if m:
                return self.send_json(jobs.read_inp(m.group(1)))
            m = re.match(r"^/api/runs/([^/]+)/download$", p)
            if m:
                tmp = jobs.make_zip(m.group(1))
                try:
                    return self.send_file(tmp, download_as=f"{m.group(1)}.zip")
                finally:
                    try:
                        os.unlink(tmp)
                    except OSError:
                        pass
            m = re.match(r"^/api/runs/([^/]+)/tally/(.+)$", p)
            if m:
                return self.send_raw_json(jobs.tally_json(m.group(1), m.group(2)))
            m = re.match(r"^/api/runs/([^/]+)/files/(.+)$", p)
            if m:
                d = jobs.run_dir(m.group(1))
                f = jobs.safe_file(d, m.group(2))
                dl = f.name if (q.get("dl") or [""])[0] == "1" else None
                return self.send_file(f, download_as=dl)
            m = re.match(r"^/api/geomcheck/([0-9-]+)/(.+)$", p)
            if m:
                d = jobs.GEOM / m.group(1)
                return self.send_file(jobs.safe_file(d, m.group(2)))
            m = re.match(r"^/api/compare/([0-9-]+)/(.+)$", p)
            if m:
                return self.send_file(jobs.safe_file(jobs.COMPARE / m.group(1), m.group(2)))
            m = re.match(r"^/api/runs/([^/]+)$", p)
            if m:
                name = jobs.check_name(m.group(1))
                if not (jobs.RUNS / name / "job.json").exists():
                    raise FileNotFoundError(name)
                return self.send_json(jobs.run_info(name, full=True))
            if p == "/favicon.ico":
                return self._headers(204, "image/x-icon", 0)
            return self.send_json({"error": "not found"}, 404)
        except BadRequest as e:
            return self.send_json({"error": str(e)}, 400 if str(e) != "forbidden" else 403)
        except FileNotFoundError as e:
            return self.send_json({"error": f"見つかりません: {e}"}, 404)
        except Exception as e:
            return self.send_json({"error": f"{e.__class__.__name__}: {e}"}, 500)

    def do_POST(self):
        if self.refused():
            return
        p = urlparse(self.path).path
        try:
            body = self.read_body()
            if p == "/api/preview":
                mode = body.get("mode", "run")
                if mode not in ("run", "gshow", "3dshow"):
                    raise BadRequest("mode が不正です")
                proj = dict(body.get("project") or {})
                if body.get("geom_check"):
                    proj["geom_check"] = body["geom_check"]
                try:
                    text, meta = inpgen.generate(proj, mode=mode)
                except BadRequest as e:
                    return self.send_json({"ok": False, "error": str(e)})
                return self.send_json({"ok": True, "input": text, "meta": meta})
            if p == "/api/inp/check":
                try:
                    text, meta = rawinp.scan(body.get("text"))
                except BadRequest as e:
                    return self.send_json({"ok": False, "error": str(e)})
                return self.send_json({"ok": True, "meta": meta, "lines": text.count("\n")})
            if p == "/api/runs":
                name = body.get("name") or datetime.now().strftime("run-%Y%m%d-%H%M%S")
                name = jobs.unique_name(jobs.check_name(name))
                if body.get("inp") is not None:      # 直接編集・アップロードした .inp をそのまま実行
                    job = jobs.start_raw_run(name, body["inp"])
                else:
                    job = jobs.start_run(name, body.get("project"))
                return self.send_json({"ok": True, "job": job}, 201)
            if p == "/api/runs/sweep":
                return self.send_json(jobs.start_sweep(body.get("base") or "sweep",
                                                       body.get("project"), body.get("param"),
                                                       body.get("values"), body.get("label")), 201)
            if p == "/api/geomcheck":
                return self.send_json(jobs.geom_check(body.get("project") or {},
                                                      body.get("mode", "gshow"),
                                                      body.get("options") or {}))
            if p == "/api/compare":
                return self.send_json(jobs.compare_plot(body.get("names"), body.get("file"),
                                                        body.get("options") or {}))
            if p == "/api/presets":
                if body.get("delete"):
                    return self.send_json(jobs.delete_user_preset(body["delete"]))
                return self.send_json(jobs.save_user_preset(body.get("label"), body.get("note"),
                                                            body.get("project")))
            m = re.match(r"^/api/runs/([^/]+)/cancel$", p)
            if m:
                return self.send_json(jobs.cancel_run(m.group(1)))
            m = re.match(r"^/api/runs/([^/]+)/delete$", p)
            if m:
                if body.get("confirm") != m.group(1):
                    raise BadRequest("確認のため、消す実行名を confirm に入れてください")
                return self.send_json(jobs.delete_run(m.group(1)))
            m = re.match(r"^/api/runs/([^/]+)/notes$", p)
            if m:
                return self.send_json(jobs.set_notes(m.group(1), body.get("notes"), body.get("tags")))
            m = re.match(r"^/api/runs/([^/]+)/plot$", p)
            if m:
                return self.send_json(jobs.make_plots(m.group(1), body.get("options") or {}))
            return self.send_json({"error": "not found"}, 404)
        except BadRequest as e:
            return self.send_json({"error": str(e)}, 400)
        except FileExistsError as e:
            return self.send_json({"error": f"同じ名前の実行が既にあります: {e}"}, 409)
        except FileNotFoundError as e:
            return self.send_json({"error": f"見つかりません: {e}"}, 404)
        except subprocess.TimeoutExpired:
            return self.send_json({"error": "タイムアウトしました"}, 504)
        except Exception as e:
            return self.send_json({"error": f"{e.__class__.__name__}: {e}"}, 500)


class Server(ThreadingHTTPServer):
    daemon_threads = True
    # 既定の 5 では、画面を開いたときの読みこみが重なると断られ、画面が途中で止まることがある
    request_queue_size = 128

    def __init__(self, host, port):
        self.bind_host = host
        if ":" in host:      # ::1 など
            self.address_family = socket.AF_INET6
        super().__init__((host, port), Handler)

    # Windows の SO_REUSEADDR は「同じポートで 2 つ起動できる」という意味になり、
    # 古いほうの画面が出続けることがある。ひとり占めにして、2 つめは起動の時点で断る。
    # Linux の SO_REUSEADDR は、止めた直後に起動し直せるようにするだけなので、そのまま使う
    allow_reuse_address = os.name != "nt"

    def server_bind(self):
        if os.name == "nt":
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def url_of(host, port):
    shown = "localhost" if host == "127.0.0.1" else f"[{host}]" if ":" in host else host
    return f"http://{shown}:{port}"


def console_running(host, port):
    """そのポートで答えるのが、このコンソールかどうか。"""
    con = http.client.HTTPConnection({"0.0.0.0": "127.0.0.1", "::": "::1"}.get(host, host), port, timeout=3)
    try:
        con.request("GET", "/")
        return (con.getresponse().getheader("Server") or "").startswith("phitscon/")
    except (OSError, http.client.HTTPException):
        return False
    finally:
        con.close()


def open_server(host, port):
    """待ち受けを始める。ポートがふさがっていたら、どうすればよいかを出して終わる。"""
    try:
        return Server(host, port)
    except OSError as e:
        if e.errno not in (errno.EADDRINUSE, errno.EACCES):
            raise
    other = 8800 if port != 8800 else 8801
    if console_running(host, port):
        print(f"PHITS Console は、もう動いています  →  {url_of(host, port)}\n"
              "  そのまま使うとき : 上のアドレスをブラウザで開いてください\n"
              "  起動し直すとき   : 先に動いているほうの窓で Ctrl+C を押してから、もう一度起動してください",
              file=sys.stderr)
    else:
        print(f"ポート {port} は使えません。ほかのプログラムが使っているようです\n"
              f"  番号を変えて起動してください（例: python server.py {other}）", file=sys.stderr)
    sys.exit(1)


def main():
    host, port = CFG["host"], int(CFG["port"])
    args = sys.argv[1:]
    if args:
        try:
            port = int(args[0])
        except ValueError:
            print(f"ポート番号が不正です: {args[0]}", file=sys.stderr)
            sys.exit(2)
    if len(args) > 1:
        host = args[1]
    if host not in ("127.0.0.1", "localhost", "::1"):
        print(f"!! {host} で待ち受けます。認証が無いので、信頼できるネットワークだけで使ってください",
              file=sys.stderr)
    srv = open_server(host, port)
    for d in (jobs.RUNS, jobs.STATE):
        d.mkdir(parents=True, exist_ok=True)
    env = jobs.env_info()
    print(f"PHITS Console {__version__}  →  {url_of(host, port)}")
    print(f"  OS          : {env['os']}")
    print(f"  PHITS       : {env['phits_exe'] or 'NOT FOUND (' + env['phits_path'] + ')'}")
    print(f"  Ghostscript : {env['ghostscript'] or 'NOT FOUND（ANGEL 図の png 化ができません）'}")
    print(f"  matplotlib  : {env['matplotlib'] or 'NOT FOUND'}  ({env['plot_python']})")
    print(f"  runs        : {env['runs_dir']}")
    print(f"  同時実行数  : {env['max_concurrent']}（config.json の max_concurrent）")
    print("  Ctrl+C で停止")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nbye")


if __name__ == "__main__":
    main()
