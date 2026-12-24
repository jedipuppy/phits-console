"""共通の小物。"""

import json
import os
import time
from datetime import datetime
from pathlib import Path


class BadRequest(Exception):
    """クライアント側の入力が不正（HTTP 400）。"""


class BrokenRecord(BadRequest):
    """記録のファイルが壊れていて読めない。中身を失わないように、上書きもしない。"""


def now_iso():
    return datetime.now().astimezone().isoformat(timespec="seconds")


def read_json(path, default=None):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def read_record(path, default, kind=dict):
    """上書きする前提で読む。無ければ default、壊れていれば BrokenRecord。

    read_json のように「読めなければ空」とすると、次に書いたとき元の中身が消えてしまう。
    """
    for i in range(5):
        try:
            with open(path, encoding="utf-8") as f:
                obj = json.load(f)
            break
        except FileNotFoundError:
            return default
        except ValueError:      # JSON や文字コードの誤り。空のファイルもここ
            raise BrokenRecord(f"記録のファイル {Path(path).name} が壊れているので、上書きせずに残しています")
        except OSError:         # Windows では、置き換えの最中に一瞬だけ開けないことがある
            if i == 4:
                raise
            time.sleep(0.05)
    if not isinstance(obj, kind):
        raise BrokenRecord(f"記録のファイル {Path(path).name} が壊れているので、上書きせずに残しています")
    return obj


def is_broken(path):
    try:
        read_record(path, {})
    except BrokenRecord:
        return True
    except OSError:
        pass
    return False


def write_json(path, obj):
    """アトミックに書く（.tmp に書いてから置き換える）。

    置き換える前にディスクまで書き出す。これが無いと、直後に電源が落ちたとき、空のファイルが残ることがある。
    """
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    tmp = Path(str(path) + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def dir_size(path):
    total = 0
    for root, _dirs, files in os.walk(path):
        for f in files:
            try:
                total += os.path.getsize(os.path.join(root, f))
            except OSError:
                pass
    return total
