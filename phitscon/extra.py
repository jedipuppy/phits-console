"""
画面で作った入力に、PHITS の文をセクション単位で書き足す。

画面に項目が無い機能（T-Product、T-LET、磁場など）を、図形や材料は画面で作ったまま使うためのもの。
セクションごとの扱い:
  [Parameters]                    同じ名前の行を置き換え、無ければ足す
  [Material] [Mat Name Color]     画面で作ったものの後ろに足す
  [Source]                        画面の線源と丸ごと入れ替える
  [Cell] [Surface] [Title] [End]  受け付けない（図形の自動計算と食い違うため）
  そのほか                          [End] の前に足す
でき上がった全体は rawinp.scan に通し、直接編集と同じ検査（絶対パス・「..」など）をかける。
"""

import re

from . import rawinp
from .util import BadRequest

MAX_CHARS = 100_000
SHOW = {"cell": "Cell", "surface": "Surface", "title": "Title", "end": "End"}
REJECT = {
    "cell": "図形は画面で描いてください",
    "surface": "図形は画面で描いてください",
    "title": "タイトルは「計算条件」で変えてください",
    "end": "書かなくて大丈夫です（自動で入ります）",
}
# 進み具合の表示や成否の判定に使うので、画面の値だけを使う
LOCKED_PARAMS = {"icntl", "maxcas", "maxbch", "file(6)"}

# 画面から差し込むひな形。{cell} は選んだ図形のセル番号に置き換わる
TEMPLATES = [
    {"id": "product", "label": "T-Product：核反応などで生まれた粒子のエネルギー",
     "text": "[ T-Product ]\n     mesh = reg\n      reg = {cell}\n   e-type = 3\n     emin = 1.0e-3\n"
             "     emax = 1.0e3\n       ne = 60\n     unit = 1\n   output = nuclear\n     axis = eng\n"
             "     part = proton neutron photon alpha\n     file = x_product.out\n   epsout = 1\n"},
    {"id": "let", "label": "T-LET：線量を LET（道のりあたりに落とすエネルギー）で分けた分布",
     "text": "[ T-LET ]\n     mesh = reg\n      reg = {cell}\n"
             "   l-type = 3\n     lmin = 0.1\n     lmax = 1000.\n       nl = 60\n     unit = 4\n"
             "     axis = let\n     part = all\n     file = x_let.out\n   epsout = 1\n"},
    {"id": "time", "label": "T-Time：粒子が出ていくまでの時間",
     "text": "[ T-Time ]\n     mesh = reg\n      reg = {cell}\n   e-type = 2\n     emin = 0.0\n     emax = 1.0e3\n"
             "       ne = 1\n   t-type = 2\n     tmin = 0.0\n     tmax = 10.\n       nt = 100\n     unit = 1\n"
             "   output = all\n     axis = t\n     part = all\n     file = x_time.out\n   epsout = 1\n"},
    {"id": "yield", "label": "T-Yield：できた原子核の種類（質量数ごと）",
     "text": "[ T-Yield ]\n     mesh = reg\n      reg = {cell}\n     unit = 1\n     axis = mass\n     part = all\n"
             "     file = x_yield.out\n   epsout = 1\n"},
    {"id": "magnet", "label": "Magnetic Field：図形の中に磁場をかける",
     "text": "[ Parameters ]\n imagnf = 1\n\n[ Magnetic Field ]\n    reg   typ   gap    mgf     trcl\n    {cell}   2     10.0   10.0    0\n"},
]


def _name(line):
    m = rawinp.SECTION_RE.match(line)
    return re.sub(r"\s+", "", m.group(1)).lower() if m else None


def _split(text):
    """[(セクション名, [行…])]。最初の要素は見出しの前の行（名前 None）。"""
    parts = [(None, [])]
    for line in text.split("\n"):
        n = _name(line)
        if n is not None:
            parts.append((n, []))
        parts[-1][1].append(line)
    return parts


def _strip_blank(lines):
    lines = [x.rstrip() for x in lines]
    while lines and not lines[-1]:
        lines.pop()
    return lines


def _param_key(line):
    m = rawinp.KV_RE.match(line)
    return re.sub(r"\s+", "", m.group(1)).lower() if m else None


def _is_comment(line):
    return not line.strip() or line.lstrip().startswith(("#", "$", "%", "//"))


def merge(base, extra):
    """base（画面から作った入力）に extra を足した (text, 足した分のタリー情報, 警告) を返す。"""
    if not isinstance(extra, str):
        raise BadRequest("書き足す文は文字列で送ってください")
    if len(extra) > MAX_CHARS:
        raise BadRequest("書き足す文が長すぎます")
    extra = extra.replace("\r\n", "\n").replace("\r", "\n").replace("\t", "    ")
    head, *adds = _split(extra)
    if any(not _is_comment(x) for x in head[1]):
        raise BadRequest("書き足す文は、[ T-Product ] のようなセクション名の行から始めてください")
    if not adds:
        return base, [], []

    parts = _split(base)
    warnings = []
    tail = []
    for name, lines in adds:
        if name in REJECT:
            raise BadRequest(f"書き足す文: [ {SHOW[name]} ] は使えません。{REJECT[name]}")
        lines = _strip_blank(lines)
        at = next((i for i, (n, _) in enumerate(parts) if n == name), None)
        if name == "parameters":
            body = _strip_blank(parts[at][1])
            for line in lines[1:]:
                key = _param_key(line)
                if key in LOCKED_PARAMS:
                    raise BadRequest(f"書き足す文: {key} は「計算条件」の値を使うので、ここでは変えられません")
                hit = next((i for i, x in enumerate(body) if key and _param_key(x) == key), None)
                if hit is None:
                    body.append(line)
                else:
                    body[hit] = line
            parts[at] = (name, body + [""])
        elif name == "source":
            parts[at] = (name, lines + [""])
            warnings.append("書き足した [ Source ] を使います（左の「線源」の設定は使いません）")
        elif name in ("material", "matnamecolor") and at is not None:
            body = lines[1:]
            if name == "matnamecolor":      # 見出し行（mat name size color）は 1 つだけ
                body = [x for x in body if not x.split()[:1] == ["mat"]]
            parts[at] = (name, _strip_blank(parts[at][1]) + body + [""])
        else:
            tail.append((name, lines + [""]))
    end = next(i for i, (n, _) in enumerate(parts) if n == "end")
    parts[end:end] = tail
    text = "\n".join(line for _, lines in parts for line in lines)
    if not text.endswith("\n"):
        text += "\n"

    before = {f["file"] for f in rawinp.scan(base)[1]["files"]}
    text, meta = rawinp.scan(text)
    names = [f["file"].lower() for f in meta["files"]]
    dup = next((n for n in names if names.count(n) > 1), None)
    if dup:
        raise BadRequest(f"書き足す文: 出力ファイル名 {dup} が重なっています。file = を別の名前にしてください")
    return text, [f for f in meta["files"] if f["file"] not in before], warnings + meta["warnings"]
