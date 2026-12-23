"""
PHITS タリー出力（ANGEL 形式の .out）を JSON 向けの dict にする。

読み取るもの:
  - 1D ブロック  : `h: n x y(name),... n ...` に続く数値行
                    （下端 上端 値 相対誤差 [値 相対誤差 ...]）
  - 2D ブロック  : `hc: y = y0 to y1 by dy ; x = x0 to x1 by dx ;` に続く ny*nx 個の値
                    （1 行目が y0、x は昇順）
  - gshow の境界線: `hb: line ...` の後の `clip:` 座標列（2 点ずつで 1 線分）
  - ページの見出し: データ直後の `'no. = 1, ...'` 行
  - T-Deposit2 の表: `#  e1  e2  number  r.err` に続く 4 列（axis = e12, 2d-type = 4）
カラーバー用の hc（`z:` 行の後に来る）は読み飛ばす。
"""

import re

NUM = r"[-+]?(?:\d+\.?\d*|\.\d+)(?:[eEdD][-+]?\d+)?"
HC_RE = re.compile(
    rf"^hc:\s*y\s*=\s*({NUM})\s+to\s+({NUM})\s+by\s+({NUM})\s*;\s*"
    rf"x\s*=\s*({NUM})\s+to\s+({NUM})\s+by\s+({NUM})", re.I)
SERIES_RE = re.compile(r"y\(\s*([^),]*?)\s*\)")


COINC_RE = re.compile(r"^#\s*e1\s+e2\s+number\s+r\.err", re.I)


def _f(s):
    return float(s.replace("D", "E").replace("d", "e"))


def _is_numline(line):
    toks = line.split()
    if not toks:
        return False
    try:
        for t in toks:
            _f(t)
        return True
    except ValueError:
        return False


def _count(a, b, d):
    if d == 0:
        return 1
    return abs(int(round((b - a) / d))) + 1


def _uniform(v):
    d = v[1] - v[0]
    return all(abs(b - a - d) <= 1e-3 * d for a, b in zip(v, v[1:]))


def _header_edges(lines):
    """見出しの「data = ( e(i), i = 1, ne + 1 )」に続くビンの境界を、出てくる順に返す。"""
    out, cur = [], None
    for line in lines:
        s = line.strip().lstrip("$").strip()
        if s.startswith("data = ( e(i)"):
            cur = []
            out.append(cur)
        elif cur is not None and _is_numline(s):
            cur.extend(_f(v) for v in s.split())
        else:
            cur = None
    return out


def _lower_edges(v, edges):
    """表の e の列 → ビンの下端。PHITS は、等間隔のビンでは中央の値、任意のビンでは下端を書く。"""
    if edges and len(edges) == len(v) + 1:
        return edges[:-1]
    d = v[1] - v[0]
    if _uniform(v) and abs(v[0] - d / 2) <= 1e-3 * d:
        return [x - d / 2 for x in v]
    return v


def _coincidence_block(rows, edges=()):
    """T-Deposit2 の (e1, e2, 値, 相対誤差) の表 → 2D ブロック（横 = 検出器 1）。"""
    xs, ys = sorted({r[0] for r in rows}), sorted({r[1] for r in rows})
    if len(xs) < 2 or len(ys) < 2 or len(rows) != len(xs) * len(ys):
        return None
    ix, iy = {v: i for i, v in enumerate(xs)}, {v: i for i, v in enumerate(ys)}
    z = [[0.0] * len(xs) for _ in ys]
    err = [[0.0] * len(xs) for _ in ys]
    for a, b, v, e in rows:
        z[iy[b]][ix[a]], err[iy[b]][ix[a]] = v, e
    xs = _lower_edges(xs, edges[0] if edges else None)
    ys = _lower_edges(ys, edges[1] if len(edges) > 1 else None)
    blk = {"kind": "2d", "coincidence": True, "log": True, "page": None, "z": z, "err": err,
           "e1": xs, "e2": ys, "nx": len(xs), "ny": len(ys)}
    for ax, v, n in (("x", xs, 1), ("y", ys, 2)):
        if _uniform(v):
            d = v[1] - v[0]
            blk.update({f"{ax}0": v[0] + d / 2, f"{ax}1": v[-1] + d / 2, f"d{ax}": d,
                        f"{ax}label": f"Deposit energy in detector {n} [MeV]"})
        else:           # 幅がそろわないビンは番号で並べる
            blk.update({f"{ax}0": 1.0, f"{ax}1": float(len(v)), f"d{ax}": 1.0,
                        f"{ax}label": f"Energy bin number of detector {n}"})
    return blk


def parse(text, max_cells=4_000_000):
    lines = text.splitlines()
    blocks = []
    labels = {"x": "", "y": ""}
    log_scale = False
    in_legend = False
    last = None
    pending_title = None
    boundary = []
    i, n = 0, len(lines)
    while i < n:
        line = lines[i]
        s = line.strip()
        if COINC_RE.match(s):
            rows, edges = [], _header_edges(lines[:i])
            i += 1
            while i < n and _is_numline(lines[i]) and len(lines[i].split()) == 4:
                rows.append([_f(v) for v in lines[i].split()])
                i += 1
            last = _coincidence_block(rows, edges) if rows else None
            if last:
                blocks.append(last)
            continue
        if s.startswith("#"):
            i += 1
            continue
        if s.startswith("x:"):
            labels["x"] = s[2:].strip()
            in_legend = False
        elif s.startswith("y:") and not in_legend:
            labels["y"] = s[2:].strip()
        elif s.startswith("z:"):
            in_legend = True
        elif s.startswith("p:"):
            if re.search(r"\b(zlog|ylog)\b", s):
                log_scale = True
            if re.search(r"\b(zlin|ylin)\b", s):
                log_scale = False
        elif s.startswith("'"):
            title = s.strip("'").strip()
            if last is not None and last["kind"] == "1d" and not last.get("page"):
                last["page"] = title          # 1D は見出しがデータの後に来る
            else:
                pending_title = title         # 2D は前に来る
        elif s.startswith("hb:"):
            # 続く clip:/frame: の座標列（frame は枠なので除く）
            j = i + 1
            mode = None
            pts = []
            while j < n:
                t = lines[j].strip()
                if t in ("clip:", "frame:"):
                    mode = t[:-1]
                elif _is_numline(t) and len(t.split()) == 2:
                    if mode == "clip":
                        pts.append([_f(v) for v in t.split()])
                else:
                    break
                j += 1
            for k in range(0, len(pts) - 1, 2):
                boundary.append(pts[k] + pts[k + 1])
            i = j
            continue
        elif s.startswith("hc:") and not in_legend:
            m = HC_RE.match(s)
            if m:
                y0, y1, dy, x0, x1, dx = (_f(g) for g in m.groups())
                ny, nx = _count(y0, y1, dy), _count(x0, x1, dx)
                need = ny * nx
                vals = []
                j = i + 1
                if need > max_cells:
                    raise ValueError(f"2D データが大きすぎます ({nx}x{ny})")
                while j < n and len(vals) < need and _is_numline(lines[j]):
                    vals.extend(_f(v) for v in lines[j].split())
                    j += 1
                if len(vals) >= need:
                    rows = [vals[r * nx:(r + 1) * nx] for r in range(ny)]
                    last = {"kind": "2d", "xlabel": labels["x"], "ylabel": labels["y"],
                            "x0": x0, "x1": x1, "dx": dx, "nx": nx,
                            "y0": y0, "y1": y1, "dy": dy, "ny": ny,
                            "log": log_scale, "z": rows, "page": pending_title}
                    pending_title = None
                    blocks.append(last)
                i = j
                continue
        elif s.startswith("h:") and not in_legend:
            head = s[2:].split()
            names = SERIES_RE.findall(s)
            edge_cols = 2 if head[:2] == ["n", "x"] else 1
            rows = []
            j = i + 1
            while j < n and lines[j].lstrip().startswith("#"):   # 列見出しのコメント
                j += 1
            while j < n and _is_numline(lines[j]):
                rows.append([_f(v) for v in lines[j].split()])
                j += 1
            if rows:
                ncol = len(rows[0])
                nser = max(0, (ncol - edge_cols) // 2)
                if not names or len(names) != nser:
                    names = [f"y{k + 1}" for k in range(nser)]
                blk = {"kind": "1d", "xlabel": labels["x"], "ylabel": labels["y"],
                       "log": log_scale, "edges": edge_cols == 2,
                       "x": [r[0] for r in rows],
                       "series": []}
                if edge_cols == 2:
                    blk["x_hi"] = [r[1] for r in rows]
                for k, name in enumerate(names):
                    c = edge_cols + 2 * k
                    blk["series"].append({
                        "name": name.strip() or f"y{k + 1}",
                        "y": [r[c] if c < len(r) else None for r in rows],
                        "err": [r[c + 1] if c + 1 < len(r) else None for r in rows],
                    })
                last = blk
                blocks.append(blk)
            i = j
            continue
        i += 1
    for b in blocks:
        if b["kind"] == "2d" and boundary:
            b["boundary"] = boundary
    return {"blocks": blocks}


def parse_file(path, **kw):
    with open(path, encoding="utf-8", errors="replace") as f:
        return parse(f.read(), **kw)


def summarize_phits_out(text):
    """phits.out から版・CPU 時間・ジオメトリエラー数・エラー文を拾う。"""
    info = {}
    m = re.search(r"Version\s*=\s*([\d.]+)", text)
    if m:
        info["version"] = m.group(1)
    m = re.search(r"total cpu time\s*=\s*(" + NUM + ")", text)
    if m:
        info["cpu_time_s"] = _f(m.group(1))
    m = re.search(r"Number of unrecovered errors\s*=\s*(\d+)", text)
    if m:
        info["geometry_errors"] = int(m.group(1))
    m = re.search(r"maxcas\s*=\s*(\d+)", text)
    if m:
        info["maxcas"] = int(m.group(1))
    m = re.search(r"maxbch\s*=\s*(\d+)", text)
    if m:
        info["maxbch"] = int(m.group(1))
    return info
