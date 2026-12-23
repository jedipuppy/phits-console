"""
要求の送り元の確認。

このサーバには認証が無い。127.0.0.1 だけで待ち受けていても、同じ PC のブラウザで開いた
ほかのサイトのページからは要求を送れてしまうので、コンソール自身の画面から来たものだけを通す。

  Host    知らないドメイン名なら断る（DNS リバインディング対策）。IP アドレスは通す
  Origin  付いていれば、Host と同じでなければ断る（ほかのサイトのページからの要求）
  POST    Content-Type が application/json でなければ断る（フォームなどの単純な要求）
"""

import ipaddress
import socket

from .config import CFG


def _hostname(netloc):
    """"localhost:8766" / "[::1]:8766" → ポートと [] を除いた名前。"""
    if netloc.startswith("["):
        return netloc[1:].split("]", 1)[0]
    return netloc.rsplit(":", 1)[0] if ":" in netloc else netloc


def _is_ip(name):
    try:
        ipaddress.ip_address(name)
        return True
    except ValueError:
        return False


def _known_names(bind_host):
    me = socket.gethostname().lower()
    extra = CFG["allowed_hosts"] or []
    return {"localhost", me, me + ".local", str(bind_host).lower(), *(str(h).lower() for h in extra)}


def refusal(method, headers, bind_host):
    """断るなら (HTTP の状態コード, 理由)、通すなら None。"""
    host = (headers.get("Host") or "").strip().lower()
    name = _hostname(host)
    if not name or not (_is_ip(name) or name in _known_names(bind_host)):
        return 403, (f"「{name}」という名前では開けません。http://localhost:ポート番号 で開くか、"
                     "この名前を config.json の allowed_hosts に足してください")
    origin = headers.get("Origin")
    if origin is not None and origin.strip().lower() != f"http://{host}":
        return 403, "ほかのサイトからの要求は受け付けません"
    if method == "POST":
        ctype = (headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
        if ctype != "application/json":
            return 415, "Content-Type は application/json にしてください"
    return None
