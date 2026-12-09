"""
手書き・アップロードされた PHITS 入力ファイル（.inp）をそのまま実行するための検査。

UI の project から作る入力（inpgen）と違い、テキストは PHITS に渡すまで中身を作り替えない。
ここでやるのは次の 3 つだけ:
  1. 危ない書き方（出力先を実行ディレクトリの外へ向ける等）を弾く
  2. タリー出力ファイル名・バッチ数など、結果表示と成否判定に要る情報を拾う（meta）
  3. 実行はできるが気を付けるべき点を warnings にする

PHITS の文法そのものは検証しない（エラーは PHITS 自身が log に出す）。
"""

import re

from .inpgen import UNIT_LABELS
from .util import BadRequest

MAX_BYTES = 2 * 1024 * 1024
SECTION_RE = re.compile(r"^\s*\[\s*([^\]]*?)\s*\]")
KV_RE = re.compile(r"^\s*([A-Za-z][\w\-]*(?:\(\s*\d+\s*\))?)\s*=\s*(.*?)\s*$")
INFL_RE = re.compile(r"^\s*infl\s*:\s*\{?\s*([^}\s]+)", re.I)
FILE_RE = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_.+-]{0,127}$")
ABS_RE = re.compile(r"^(?:[A-Za-z]:|[\\/]|~)")
# [Parameters] の中で、PHITS 本体・断面積ライブラリを指す絶対パスを許す file(n)
LIB_FILE_KEYS = {"file(1)", "file(7)"}
NON_TALLY = {"t-gshow", "t-3dshow"}


def _strip(value):
    """行末コメント（# と $）を落として前後の引用符・空白を除く。"""
    value = re.split(r"[#$]", value, maxsplit=1)[0].strip()
    return value.strip("'\"").strip()


def _int(value):
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return None


def _bad_path(path, allow_abs):
    parts = re.split(r"[\\/]+", path)
    if ".." in parts:
        return "「..」を含むパス"
    if not allow_abs and ABS_RE.match(path):
        return "絶対パス"
    return None


def normalize(text):
    if not isinstance(text, str):
        raise BadRequest("入力ファイルのテキストが必要です")
    text = text.lstrip("﻿").replace("\r\n", "\n").replace("\r", "\n")
    if not text.strip():
        raise BadRequest("入力ファイルが空です")
    if "\x00" in text:
        raise BadRequest("バイナリファイルのようです（NUL 文字を含んでいます）")
    if len(text.encode("utf-8")) > MAX_BYTES:
        raise BadRequest("入力ファイルが大きすぎます（2 MB まで）")
    if not text.endswith("\n"):
        text += "\n"
    return text


def scan(text):
    """text を検査して (正規化した text, meta) を返す。拒否するものは BadRequest。"""
    text = normalize(text)
    warnings, files = [], []
    params = {}
    title = ""
    section = None            # 小文字化した現在のセクション名（例 "t-track"）
    tally = None              # 現在のタリーの情報
    has = set()
    long_lines = []

    def close_tally():
        nonlocal tally
        if tally is None:
            return
        fn = tally.get("file")
        if not fn:
            warnings.append(f"[ {tally['type']} ] に file = がありません（PHITS がエラーにします）")
        elif not fn.endswith(".out"):
            warnings.append(f"{fn}: 拡張子が .out ではないので、結果の対話表示には出ません")
        elif not FILE_RE.match(fn):
            warnings.append(f"{fn}: ファイル名が英数字・_ . - + 以外を含むため、結果の対話表示には出ません")
        else:
            unit = _int(tally.get("unit"))
            files.append({"file": fn, "type": tally["type"], "axis": tally.get("axis", ""),
                          "unit": UNIT_LABELS.get(tally["type"], {}).get(unit),
                          "index": len(files)})
        tally = None

    for no, line in enumerate(text.split("\n"), 1):
        if len(line) > 200:
            long_lines.append(no)
        m = SECTION_RE.match(line)
        if m:
            close_tally()
            section = re.sub(r"\s+", "", m.group(1)).lower()
            has.add(section)
            if section.startswith("t-") and section not in NON_TALLY:
                tally = {"type": section}
            continue
        if line.lstrip().startswith(("#", "$", "%", "//")):
            continue
        m = INFL_RE.match(line)
        if m:
            why = _bad_path(m.group(1), allow_abs=False)
            if why:
                raise BadRequest(f"{no} 行目: infl: に{why}は使えません（{m.group(1)}）")
            continue
        if section == "title" and not title and line.strip():
            title = line.strip()[:120]
            continue
        m = KV_RE.match(line)
        if not m:
            continue
        key = re.sub(r"\s+", "", m.group(1)).lower()
        val = _strip(m.group(2))
        if section == "parameters":
            params[key] = val
        elif tally is not None:
            tally.setdefault(key, val)
        # 出力の書き込み先を実行ディレクトリの外へ向けさせない
        if section != "title" and (key.startswith("file") or key.endswith("file")):
            allow_abs = section == "parameters" and key in LIB_FILE_KEYS
            why = _bad_path(val, allow_abs) if val else None
            if why:
                raise BadRequest(f"{no} 行目: {m.group(1)} に{why}は使えません（{val}）。"
                                 "出力は実行ディレクトリの中に作るので、ファイル名だけにしてください")
    close_tally()

    if "source" not in has:
        warnings.append("[ Source ] が見つかりません")
    if "cell" not in has:
        warnings.append("[ Cell ] が見つかりません")
    if not files and not any(s.startswith("t-") for s in has):
        warnings.append("タリー（[ T-Track ] など）がありません。PHITS は T-Track を 1 つ要求します")
    icntl = _int(params.get("icntl", "0"))
    if icntl not in (0, None):
        warnings.append(f"icntl = {icntl} です。通常の輸送計算は 0 です"
                        "（7 / 11 の図の確認は「断面図」「3D 図」ボタンを使ってください）")
    if long_lines:
        shown = ", ".join(str(n) for n in long_lines[:5]) + (" …" if len(long_lines) > 5 else "")
        warnings.append(f"200 文字を超える行があります（{shown} 行目）。PHITS が途中で切ります")
    if not text.isascii():
        warnings.append("日本語など ASCII 以外の文字を含みます。PHITS が読めないことがあるので、"
                        "コメントは英数字にするのが安全です")
    meta = {"warnings": warnings, "files": files, "title": title or "(raw input)",
            "maxcas": _int(params.get("maxcas")), "maxbch": _int(params.get("maxbch")),
            "omp": 0, "icntl": icntl or 0}
    return text, meta
