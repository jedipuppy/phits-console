"""
project JSON → PHITS 入力ファイル。

クライアントからは構造化された project JSON だけを受け取り、ここで許可リストに
沿って検証してから入力テキストを組み立てる。自由記述は project["extra"]（PHITS の文の
書き足し）だけで、extra.py が直接編集と同じ検査に通してから入れる。

ジオメトリの約束（plan.html の 06 節）:
  - bodies の配列順が描画の優先度。後ろの body ほど前面に来る。
  - body i のセル  = -S_i  と、i より後ろで外接直方体が重なる各 body j の +S_j の積
  - 内部の真空    = -W と全 body の +S の積、外部の真空 = +W
  - W（world）は全 body・線源・タリー範囲を囲む RPP を自動で作る

書式は C:/phits/lecture/basic/lec01/lec01.inp に合わせ、
C:/phits/manual/forAI/crucial_notice_forAI.txt の注意に従う
（[cell]/[surface] では # や c のコメントを使わない、線源を面から 0.001 cm ずらす、など）。
"""

import colorsys
import math
import re

from . import srckinds
from .materials import ELEMENTS, LIBRARY
from .util import BadRequest

# ---------------------------------------------------------------- 許可リスト

PARTICLES = ["proton", "neutron", "photon", "electron", "positron", "deuteron",
             "triton", "3he", "alpha", "pion+", "pion-", "muon+", "muon-"]
NUCLIDE_RE = re.compile(r"^(\d{1,3})([A-Z][a-z]?)$")          # 12C, 208Pb
MAT_NUCLIDE_RE = re.compile(r"^(\d{1,3}[A-Z][a-z]?|[A-Z][a-z]?-\d{1,3})$")  # 10B, B-10
TALLY_PARTS = PARTICLES + ["all"]
TITLE_RE = re.compile(r"^[\x20-\x7e]{0,80}$")                 # ANGEL の図に載るので ASCII

BODY_PARAMS = {
    # type: (パラメータ名, 説明)
    "RPP": ["xmin", "xmax", "ymin", "ymax", "zmin", "zmax"],
    "SPH": ["x", "y", "z", "R"],
    "RCC": ["x", "y", "z", "hx", "hy", "hz", "R"],
    "TRC": ["x", "y", "z", "hx", "hy", "hz", "R1", "R2"],
    "BOX": ["x", "y", "z", "a1x", "a1y", "a1z", "a2x", "a2y", "a2z", "a3x", "a3y", "a3z"],
    "ELL": ["x", "y", "z", "ax", "ay", "az", "r"],   # 中心・長軸ベクトル・短軸半径（R<0 形式）
}

S_TYPES = {
    1: ["x0", "y0", "z0", "z1", "r0", "r1"],
    2: ["x0", "x1", "y0", "y1", "z0", "z1"],
    3: ["x0", "y0", "z0", "x1", "y1", "z1"],
    9: ["x0", "y0", "z0", "r1", "r2"],
    13: ["x0", "y0", "z0", "z1", "r1"],
}

TALLY_TYPES = {
    "t-track":   {"mesh": ["xyz", "r-z", "reg"], "units": [1, 2, 3, 4],
                  "axis": {"xyz": ["xz", "xy", "yz", "x", "y", "z", "eng"],
                           "r-z": ["rz", "z", "r", "eng"], "reg": ["reg", "eng"]}},
    "t-deposit": {"mesh": ["xyz", "r-z", "reg"], "units": [0, 1, 2, 5, 3],
                  "axis": {"xyz": ["xz", "xy", "yz", "x", "y", "z", "eng"],
                           "r-z": ["rz", "z", "r", "eng"], "reg": ["reg", "eng"]}},
    "t-cross":   {"mesh": ["r-z", "xyz"], "units": [1, 2, 3],
                  "axis": {"r-z": ["eng", "z", "r"], "xyz": ["eng", "xy"]}},
    "t-deposit2": {"mesh": ["reg"], "units": [1], "axis": {"reg": ["e12"]}},
}
TALLY_NAMES = {"t-track": "T-Track", "t-deposit": "T-Deposit", "t-cross": "T-Cross",
               "t-deposit2": "T-Deposit2"}
UNIT_LABELS = {
    "t-track": {1: "1/cm^2/source", 2: "1/cm^2/MeV/source", 3: "1/cm^2/lethargy/source",
                4: "cm/source"},
    "t-deposit": {0: "Gy/source", 1: "MeV/cm^3/source", 2: "MeV/source",
                  5: "J/m^3/source", 3: "counts/source (pulse height)"},
    "t-cross": {1: "1/cm^2/source", 2: "1/cm^2/MeV/source", 3: "1/cm^2/lethargy/source"},
    "t-deposit2": {1: "counts/source"},
}

LIMITS = {
    "coord": 1e6,        # cm
    "maxcas": 10**9, "maxbch": 10**6,
    "bodies": 200, "materials": 60, "tallies": 12, "sources": 8,
    "mesh_n": 2000, "mesh_2d": 1_000_000, "ne": 1000, "ne2": 200,
}

SURF_WORLD = 999
CELL_VOID, CELL_OUT = 900, 901


def schema():
    """UI がフォームを組み立てるための情報。"""
    from . import extra   # extra → rawinp → inpgen と読み込むので、ここで読む
    return {
        "particles": PARTICLES, "tally_parts": TALLY_PARTS,
        "bodies": BODY_PARAMS, "s_types": {str(k): v for k, v in S_TYPES.items()},
        "tallies": TALLY_TYPES, "unit_labels": UNIT_LABELS,
        "elements": ELEMENTS, "limits": LIMITS,
        "sources": srckinds.schema(), "extra_templates": extra.TEMPLATES,
    }


# ---------------------------------------------------------------- 検証の小物

def _num(v, what, lo=None, hi=None, integer=False):
    if isinstance(v, bool) or v is None:
        raise BadRequest(f"{what}: 数値を入れてください")
    if isinstance(v, str):
        v = v.strip()
        if not re.match(r"^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$", v):
            raise BadRequest(f"{what}: 数値として読めません ({v!r})")
        v = float(v)
    if not isinstance(v, (int, float)) or not math.isfinite(v):
        raise BadRequest(f"{what}: 数値として読めません")
    if integer:
        if float(v) != int(v):
            raise BadRequest(f"{what}: 整数にしてください")
        v = int(v)
    if lo is not None and v < lo:
        raise BadRequest(f"{what}: {lo} 以上にしてください")
    if hi is not None and v > hi:
        raise BadRequest(f"{what}: {hi} 以下にしてください")
    return v


def _coord(v, what):
    return _num(v, what, -LIMITS["coord"], LIMITS["coord"])


def _choice(v, choices, what):
    if v not in choices:
        raise BadRequest(f"{what}: {v!r} は使えません（{', '.join(map(str, choices))}）")
    return v


def fmt(x):
    """PHITS に渡す数値の表記。整数はそのまま、それ以外は 10 桁の有効数字。"""
    if isinstance(x, int):
        return str(x)
    if x == int(x) and abs(x) < 1e12:
        return f"{int(x)}."
    s = f"{x:.10g}"
    return s


def _proj(p, what="proj"):
    if p in PARTICLES:
        return p
    if isinstance(p, str) and NUCLIDE_RE.match(p):
        z_sym = NUCLIDE_RE.match(p).group(2)
        if z_sym in ELEMENTS:
            return p
    raise BadRequest(f"{what}: {p!r} は使えません。粒子名か 12C のような核種で指定してください")


# ---------------------------------------------------------------- 幾何

def body_bbox(b):
    t, p = b["type"], b["p"]
    if t == "RPP":
        return [p[0], p[1], p[2], p[3], p[4], p[5]]
    if t == "SPH":
        x, y, z, r = p
        return [x - r, x + r, y - r, y + r, z - r, z + r]
    if t in ("RCC", "TRC"):
        x, y, z, hx, hy, hz = p[:6]
        r1 = p[6]
        r2 = p[7] if t == "TRC" else p[6]
        h = math.sqrt(hx * hx + hy * hy + hz * hz) or 1.0
        box = []
        for c, hc in ((x, hx), (y, hy), (z, hz)):
            s = math.sqrt(max(0.0, 1 - (hc / h) ** 2))
            lo = min(c - r1 * s, c + hc - r2 * s)
            hi = max(c + r1 * s, c + hc + r2 * s)
            box += [lo, hi]
        return box
    if t == "BOX":
        v = p[0:3]
        a = [p[3:6], p[6:9], p[9:12]]
        corners = []
        for i in (0, 1):
            for j in (0, 1):
                for k in (0, 1):
                    corners.append([v[d] + i * a[0][d] + j * a[1][d] + k * a[2][d]
                                    for d in range(3)])
        box = []
        for d in range(3):
            box += [min(c[d] for c in corners), max(c[d] for c in corners)]
        return box
    if t == "ELL":
        x, y, z, ax, ay, az, r = p
        a = math.sqrt(ax * ax + ay * ay + az * az) or 1.0
        box = []
        for c, ac in ((x, ax), (y, ay), (z, az)):
            u = ac / a
            ext = math.sqrt(a * a * u * u + r * r * (1 - u * u))
            box += [c - ext, c + ext]
        return box
    raise BadRequest(f"未知の形状: {t}")


def body_volume(b):
    t, p = b["type"], b["p"]
    if t == "RPP":
        return (p[1] - p[0]) * (p[3] - p[2]) * (p[5] - p[4])
    if t == "SPH":
        return 4 / 3 * math.pi * p[3] ** 3
    if t in ("RCC", "TRC"):
        h = math.sqrt(p[3] ** 2 + p[4] ** 2 + p[5] ** 2)
        r1 = p[6]
        r2 = p[7] if t == "TRC" else p[6]
        return math.pi * h * (r1 * r1 + r1 * r2 + r2 * r2) / 3
    if t == "BOX":
        a1, a2, a3 = p[3:6], p[6:9], p[9:12]
        cx = [a2[1] * a3[2] - a2[2] * a3[1], a2[2] * a3[0] - a2[0] * a3[2],
              a2[0] * a3[1] - a2[1] * a3[0]]
        return abs(sum(a1[i] * cx[i] for i in range(3)))
    if t == "ELL":
        a = math.sqrt(p[3] ** 2 + p[4] ** 2 + p[5] ** 2)
        return 4 / 3 * math.pi * a * p[6] * p[6]
    return None


def _bbox_overlap(a, b, eps=1e-9):
    return all(a[2 * k] < b[2 * k + 1] + eps and b[2 * k] < a[2 * k + 1] + eps for k in range(3))


def _bbox_union(boxes):
    boxes = [b for b in boxes if b]
    if not boxes:
        return None
    return [min(b[0] for b in boxes), max(b[1] for b in boxes),
            min(b[2] for b in boxes), max(b[3] for b in boxes),
            min(b[4] for b in boxes), max(b[5] for b in boxes)]


def _validate_body(b, k, mat_ids):
    if not isinstance(b, dict):
        raise BadRequest(f"body {k + 1}: 形式が不正です")
    t = _choice(b.get("type"), list(BODY_PARAMS), f"body {k + 1} の形状")
    names = BODY_PARAMS[t]
    p = b.get("p")
    if not isinstance(p, list) or len(p) != len(names):
        raise BadRequest(f"body {k + 1} ({t}): パラメータは {len(names)} 個です（{' '.join(names)}）")
    p = [_coord(v, f"body {k + 1} ({t}) の {names[i]}") for i, v in enumerate(p)]
    label = str(b.get("name") or f"body{k + 1}")[:40]
    where = f"「{label}」({t})"
    if t == "RPP":
        for d in range(3):
            if p[2 * d] >= p[2 * d + 1]:
                raise BadRequest(f"{where}: {names[2 * d]} < {names[2 * d + 1]} にしてください")
    elif t == "SPH":
        if p[3] <= 0:
            raise BadRequest(f"{where}: 半径は正にしてください")
    elif t in ("RCC", "TRC"):
        if p[3] == p[4] == p[5] == 0:
            raise BadRequest(f"{where}: 高さベクトルが 0 です")
        if p[6] <= 0 or (t == "TRC" and p[7] < 0):
            raise BadRequest(f"{where}: 半径は正にしてください")
    elif t == "BOX":
        if body_volume({"type": t, "p": p}) <= 0:
            raise BadRequest(f"{where}: 3 つのベクトルが体積を作りません")
    elif t == "ELL":
        if p[3] == p[4] == p[5] == 0 or p[6] <= 0:
            raise BadRequest(f"{where}: 長軸ベクトルと短軸半径を正しく入れてください")
    mat = b.get("mat", 0)
    mat = _num(mat, f"{where} の材料", integer=True)
    if mat != 0 and mat not in mat_ids:
        raise BadRequest(f"{where}: 材料 {mat} が定義されていません")
    dens = b.get("density")
    if dens is not None and dens != "":
        dens = _num(dens, f"{where} の密度", 1e-12, 30)
    else:
        dens = None
    return {"type": t, "p": p, "mat": mat, "density": dens, "name": label,
            "id": str(b.get("id") or f"b{k + 1}")[:40]}


def _validate_material(m, k):
    if not isinstance(m, dict):
        raise BadRequest(f"材料 {k + 1}: 形式が不正です")
    mid = _num(m.get("id"), f"材料 {k + 1} の番号", 1, 999, integer=True)
    lib = m.get("lib")
    if lib and lib != "custom":
        _choice(lib, list(LIBRARY), f"材料 {mid}")
        base = LIBRARY[lib]
        comp = base["comp"]
        dens = m.get("density", base["density"])
        name = m.get("name") or lib
        color = m.get("color") or base["color"]
    else:
        comp = m.get("comp")
        if not isinstance(comp, list) or not comp or len(comp) > 30:
            raise BadRequest(f"材料 {mid}: 組成を 1〜30 個入れてください")
        clean = []
        for el, r in comp:
            if not isinstance(el, str) or not (el in ELEMENTS or MAT_NUCLIDE_RE.match(el)):
                raise BadRequest(f"材料 {mid}: {el!r} は元素記号・核種として使えません")
            r = _num(r, f"材料 {mid} の {el} の比")
            if r == 0:
                raise BadRequest(f"材料 {mid}: {el} の比が 0 です")
            clean.append([el, r])
        if len({r > 0 for _, r in clean}) > 1:
            raise BadRequest(f"材料 {mid}: 原子数比（正）と質量比（負）を混ぜないでください")
        comp = clean
        dens = m.get("density")
        name = m.get("name") or f"mat{mid}"
        color = m.get("color") or "#bbbbbb"
    dens = _num(dens, f"材料 {mid} の密度", 1e-12, 30)
    name = re.sub(r"[^A-Za-z0-9_+\-.]", "_", str(name))[:24] or f"mat{mid}"
    if not re.match(r"^#[0-9a-fA-F]{6}$", str(color)):
        color = "#bbbbbb"
    return {"id": mid, "comp": comp, "density": dens, "name": name, "color": color}


# ---------------------------------------------------------------- 線源

def _validate_source(s, k, n_src, geo_box):
    if not isinstance(s, dict):
        raise BadRequest(f"線源 {k + 1}: 形式が不正です")
    kind = _choice(s.get("kind", "beam"), srckinds.KINDS, f"線源 {k + 1} の種類")
    if kind == "cosmic":
        c, ctr, radius, warn = srckinds.validate_cosmic(s, k, _num, geo_box)
        return {"kind": kind, "s_type": 9, "x0": ctr[0], "y0": ctr[1], "z0": ctr[2],
                "r1": radius, "r2": radius, "dir": "iso", "parts": c.pop("parts"), "cosmic": c,
                "warn": warn}
    st = _choice(_num(s.get("s_type", 1), "s-type", integer=True), list(S_TYPES), "s-type")
    out = {"kind": kind, "s_type": st}
    if kind == "ri":
        out.update(srckinds.validate_ri(s, k, _num, ELEMENTS))
    else:
        out["proj"] = _proj(s.get("proj", "proton"))
    for key in S_TYPES[st]:
        default = 0.0
        if st == 13 and key == "z1":
            default = s.get("z0", 0.0)
        out[key] = _coord(s.get(key, default), f"線源 {k + 1} の {key}")
    if st == 1:
        if out["r0"] < 0 or out["r1"] < 0 or (out["r1"] and out["r1"] >= out["r0"]):
            raise BadRequest("s-type=1: 0 ≤ r1 < r0 にしてください（r1 は中空部の半径）")
        if out["z1"] < out["z0"]:
            raise BadRequest("s-type=1: z0 ≤ z1 にしてください")
    if st == 2:
        for a, b in (("x0", "x1"), ("y0", "y1"), ("z0", "z1")):
            if out[b] < out[a]:
                raise BadRequest(f"s-type=2: {a} ≤ {b} にしてください")
    if st == 3:
        for key in ("x1", "y1", "z1"):
            if out[key] < 0:
                raise BadRequest(f"s-type=3: {key}（半値全幅）は 0 以上にしてください")
    if st == 9:
        if out["r2"] <= 0 or out["r1"] < 0 or out["r1"] > out["r2"]:
            raise BadRequest("s-type=9: 0 ≤ r1 ≤ r2 かつ r2 > 0 にしてください")
    if st == 13:
        if out["r1"] < 0:
            raise BadRequest("s-type=13: r1（半値全幅）は 0 以上にしてください")
        if out["z1"] < out["z0"]:
            raise BadRequest("s-type=13: z0 ≤ z1 にしてください")
    d = s.get("dir", 1.0)
    if d in ("all",) or (st == 9 and d in ("-all", "iso")):
        out["dir"] = d
    else:
        out["dir"] = _num(d, "dir（方向余弦）", -1, 1)
        if s.get("phi") not in (None, "") and abs(out["dir"]) < 1:
            out["phi"] = _num(s.get("phi"), "phi（方位角）", -360, 360)
    if s.get("dom") not in (None, "", 0):
        out["dom"] = _num(s.get("dom"), "dom（広がり角）", 0, 180)
    if kind == "ri":
        return out

    e = s.get("energy") or {"mode": "mono", "e0": s.get("e0", 100)}
    mode = _choice(e.get("mode", "mono"), ["mono", "gauss", "hist"], "エネルギー分布")
    if mode == "mono":
        out["energy"] = {"mode": "mono", "e0": _num(e.get("e0"), "e0", 1e-11, 1e7)}
    elif mode == "gauss":
        g = {"mode": "gauss"}
        g["eg0"] = _num(e.get("eg0"), "中心エネルギー eg0", 1e-11, 1e7)
        g["eg1"] = _num(e.get("eg1"), "半値全幅 eg1", 0, 1e7)
        g["eg2"] = _num(e.get("eg2", 0), "下限 eg2", 0, 1e7)
        g["eg3"] = _num(e.get("eg3", 2 * g["eg0"]), "上限 eg3", 0, 1e7)
        if g["eg2"] >= g["eg3"]:
            raise BadRequest("エネルギーの下限 < 上限 にしてください")
        out["energy"] = g
    else:
        bins = e.get("bins")
        if not isinstance(bins, list) or not (1 <= len(bins) <= 500):
            raise BadRequest("ヒストグラムのビンを 1〜500 個入れてください")
        clean = []
        for i, pair in enumerate(bins):
            if not isinstance(pair, (list, tuple)) or len(pair) != 2:
                raise BadRequest(f"ビン {i + 1}: [下端, 重み] で入れてください")
            clean.append([_num(pair[0], f"ビン {i + 1} の下端", 0, 1e7),
                          _num(pair[1], f"ビン {i + 1} の重み", 0)])
        emax = _num(e.get("emax"), "最後のビンの上端", 0, 1e7)
        edges = [b[0] for b in clean] + [emax]
        if any(edges[i] >= edges[i + 1] for i in range(len(edges) - 1)):
            raise BadRequest("ビンの端は昇順にしてください")
        out["energy"] = {"mode": "hist", "bins": clean, "emax": emax}
    if n_src > 1:
        out["ratio"] = _num(s.get("ratio", 1), f"線源 {k + 1} の強度比", 0)
    return out


def _source_planes(bodies):
    """x, y, z それぞれに垂直な境界面の位置（軸に平行な形状のみ）。"""
    planes = {"x": set(), "y": set(), "z": set()}
    for b in bodies:
        t, p = b["type"], b["p"]
        if t == "RPP":
            for d, ax in enumerate("xyz"):
                planes[ax].update((p[2 * d], p[2 * d + 1]))
        elif t in ("RCC", "TRC"):
            h = p[3:6]
            for d, ax in enumerate("xyz"):
                if h[d] and not any(h[e] for e in range(3) if e != d):
                    planes[ax].update((p[d], p[d] + h[d]))
    return planes


def _shift_off_planes(s, k, planes, warnings):
    """面にちょうど乗る面線源は 0.001 cm ずらす（crucial_notice）。"""
    d, phi = s["dir"], math.radians(s.get("phi", 0))
    side = 0 if isinstance(d, str) else math.sqrt(max(0.0, 1 - d * d))
    along = {"z": 0 if isinstance(d, str) else d, "x": side * math.cos(phi), "y": side * math.sin(phi)}
    for ax in {1: "z", 13: "z", 2: "zxy"}.get(s["s_type"], ""):
        a, b = ax + "0", ax + "1"
        if s[a] != s[b] or s[a] not in planes[ax]:
            continue
        # ビームの手前側へ。向きの無い線源は + 側へ
        shift = -0.001 if not isinstance(d, str) and along[ax] > -1e-9 else 0.001
        warnings.append(f"線源 {k + 1} が境界面 {ax}={fmt(float(s[a]))} に乗っていたので {shift:+g} cm ずらしました")
        s[a] = s[b] = s[a] + shift


# ---------------------------------------------------------------- タリー

def _mesh_axis(t, key, what, lo=None):
    if not isinstance(t, dict):
        raise BadRequest(f"{what}: 範囲を入れてください")
    a = _coord(t.get("min"), f"{what} の最小")
    b = _coord(t.get("max"), f"{what} の最大")
    n = _num(t.get("n", 1), f"{what} の分割数", 1, LIMITS["mesh_n"], integer=True)
    if lo is not None and a < lo:
        raise BadRequest(f"{what} の最小は {lo} 以上にしてください")
    if a >= b:
        raise BadRequest(f"{what}: 最小 < 最大 にしてください")
    return {"min": a, "max": b, "n": n}


def _validate_tally(t, k, bodies_by_id, auto_box, src_center=(0.0, 0.0, 0.0),
                    emax_default=1e3):
    if not isinstance(t, dict):
        raise BadRequest(f"タリー {k + 1}: 形式が不正です")
    tt = _choice(t.get("type"), list(TALLY_TYPES), f"タリー {k + 1} の種類")
    spec = TALLY_TYPES[tt]
    mesh = _choice(t.get("mesh", spec["mesh"][0]), spec["mesh"], f"タリー {k + 1} の mesh")
    axis = _choice(t.get("axis", spec["axis"][mesh][0]), spec["axis"][mesh],
                   f"タリー {k + 1} の axis")
    unit = _choice(_num(t.get("unit", spec["units"][0]), "unit", integer=True),
                   spec["units"], f"タリー {k + 1} の unit")
    where = f"タリー {k + 1} ({tt})"
    out = {"type": tt, "mesh": mesh, "axis": axis, "unit": unit}
    parts = t.get("part", ["all"])
    if isinstance(parts, str):
        parts = parts.split()
    if not isinstance(parts, list) or not parts or len(parts) > 6:
        raise BadRequest(f"{where}: 粒子を 1〜6 個選んでください")
    out["part"] = [_choice(p, TALLY_PARTS, f"{where} の粒子") for p in parts]
    title = str(t.get("title") or "")
    if not TITLE_RE.match(title):
        raise BadRequest(f"{where}: タイトルは半角英数字 80 文字までにしてください（ANGEL の図に載るため）")
    out["title"] = title

    auto = bool(t.get("auto_range", True))
    if mesh == "xyz":
        # auto: 図にする軸はジオメトリ全体、それ以外は線源中心の薄い板（slab）に絞る
        size = max(auto_box[1] - auto_box[0], auto_box[3] - auto_box[2],
                   auto_box[5] - auto_box[4]) if auto_box else 1.0
        slab_w = _num((t.get("slab") or {}).get("width", max(0.2, round(size * 0.1, 3))),
                      f"{where} の奥行き幅", 1e-6, 1e6)
        plotted = axis if axis in ("xy", "yz", "xz") else (axis if axis in "xyz" else "xyz")
        for d, ax in enumerate("xyz"):
            given = t.get(ax) or {}
            if auto and auto_box:
                if ax in plotted:
                    n_def = 100 if len(plotted) <= 2 else 1
                    spec_ax = {"min": auto_box[2 * d], "max": auto_box[2 * d + 1],
                               "n": given.get("n", n_def)}
                else:
                    c = src_center[d]
                    if not (auto_box[2 * d] <= c <= auto_box[2 * d + 1]):
                        c = (auto_box[2 * d] + auto_box[2 * d + 1]) / 2
                    spec_ax = {"min": c - slab_w / 2, "max": c + slab_w / 2, "n": 1}
            else:
                spec_ax = given
            out[ax] = _mesh_axis(spec_ax, ax, f"{where} の {ax}")
        cells = out["x"]["n"] * out["y"]["n"] * out["z"]["n"]
        if cells > LIMITS["mesh_2d"] * 2:
            raise BadRequest(f"{where}: メッシュが多すぎます（{cells}）")
    elif mesh == "r-z":
        r = t.get("r") or {}
        z = t.get("z") or {}
        out["x0"] = _coord(t.get("x0", src_center[0] if auto else 0), "x0")
        out["y0"] = _coord(t.get("y0", src_center[1] if auto else 0), "y0")
        if auto and auto_box:
            rmax = max(abs(auto_box[0] - out["x0"]), abs(auto_box[1] - out["x0"]),
                       abs(auto_box[2] - out["y0"]), abs(auto_box[3] - out["y0"]))
            r = {"min": 0, "max": r.get("max") or rmax, "n": r.get("n", 1 if axis != "r" else 50)}
            z = {"min": auto_box[4], "max": auto_box[5], "n": z.get("n", 100 if axis in ("z", "rz") else 1)}
        out["r"] = _mesh_axis(r, "r", f"{where} の r", lo=0)
        out["z"] = _mesh_axis(z, "z", f"{where} の z")
    else:  # reg
        regs = t.get("reg") or []
        if tt == "t-deposit2" and (not isinstance(regs, list) or len(regs) != 2 or regs[0] == regs[1]
                                   or not all(regs)):
            raise BadRequest(f"{where}: 検出器にする body を、ちょうど 2 つ選んでください")
        if not isinstance(regs, list) or not regs:
            raise BadRequest(f"{where}: 対象の body を 1 つ以上選んでください")
        clean = []
        for bid in regs:
            if bid not in bodies_by_id:
                raise BadRequest(f"{where}: body {bid!r} がありません")
            clean.append(bid)
        out["reg"] = clean

    needs_e = axis == "eng" or tt in ("t-track", "t-cross")
    e = t.get("e") or {}
    if needs_e:
        scale = _choice(e.get("scale", "log" if axis == "eng" else "lin"), ["log", "lin"], "エネルギー刻み")
        ne = _num(e.get("n", 50 if axis == "eng" else 1), f"{where} のエネルギー分割数",
                  1, LIMITS["ne"], integer=True)
        emin = _num(e.get("min", 1e-3 if scale == "log" else 0), f"{where} の emin", 0, 1e8)
        emax = _num(e.get("max", emax_default), f"{where} の emax", 0, 1e8)
        if emin >= emax:
            raise BadRequest(f"{where}: emin < emax にしてください")
        if scale == "log" and emin <= 0:
            raise BadRequest(f"{where}: 対数刻みでは emin を正にしてください")
        out["e"] = {"scale": scale, "n": ne, "min": emin, "max": emax}
    if tt == "t-deposit2":
        # 結果の画面で閾値を動かせるように、等間隔のビンにする
        out["e"] = {"scale": "lin", "min": 0.0,
                    "n": _num(e.get("n", 40), f"{where} の分割数", 2, LIMITS["ne2"], integer=True),
                    "max": _num(e.get("max", 20), f"{where} の最大エネルギー", 1e-6, 1e7)}
    if tt == "t-deposit":
        out["output"] = "deposit" if axis == "eng" else "dose"
        if axis == "eng":
            out["unit"] = 3
        elif out["unit"] == 3:
            out["unit"] = 0
    if tt == "t-cross":
        out["output"] = _choice(t.get("output", "flux"), ["flux", "current"], f"{where} の output")
    out["gshow"] = _choice(_num(t.get("gshow", 3), "gshow", integer=True), [0, 1, 2, 3],
                           "gshow") if axis in ("xy", "yz", "xz") else 0
    out["slab"] = t.get("slab")   # 2D の奥行き（UI 用の補助、そのまま返す）
    return out


# ---------------------------------------------------------------- 組み立て

def validate(project):
    if not isinstance(project, dict):
        raise BadRequest("project はオブジェクトで送ってください")
    title = str(project.get("title") or "PHITS console run")
    if not TITLE_RE.match(title):
        raise BadRequest("タイトルは半角英数字 80 文字までにしてください")

    pr = project.get("parameters") or {}
    params = {
        "maxcas": _num(pr.get("maxcas", 1000), "maxcas", 1, LIMITS["maxcas"], integer=True),
        "maxbch": _num(pr.get("maxbch", 10), "maxbch", 1, LIMITS["maxbch"], integer=True),
        "negs": _choice(_num(pr.get("negs", -1), "negs", integer=True), [-1, 0, 1, 2], "negs"),
        "e_mode": _choice(_num(pr.get("e_mode", 0), "e-mode", integer=True), [0, 1, 2], "e-mode"),
        "rseed": _num(pr.get("rseed", 0), "rseed", -1e9, 1e9),
        "nucdata": _choice(_num(pr.get("nucdata", 1), "nucdata", integer=True), [0, 1], "nucdata"),
        "emin_n": _num(pr.get("emin_n", 1e-10), "中性子のカットオフ", 1e-11, 1e3),
    }

    mats = project.get("materials") or []
    if not isinstance(mats, list) or len(mats) > LIMITS["materials"]:
        raise BadRequest(f"材料は {LIMITS['materials']} 個までです")
    materials = [_validate_material(m, k) for k, m in enumerate(mats)]
    ids = [m["id"] for m in materials]
    if len(set(ids)) != len(ids):
        raise BadRequest("材料番号が重複しています")
    mat_by_id = {m["id"]: m for m in materials}

    bl = project.get("bodies") or []
    if not isinstance(bl, list) or not bl:
        raise BadRequest("ジオメトリに body を 1 つ以上描いてください")
    if len(bl) > LIMITS["bodies"]:
        raise BadRequest(f"body は {LIMITS['bodies']} 個までです")
    bodies = [_validate_body(b, k, mat_by_id) for k, b in enumerate(bl)]
    bid = [b["id"] for b in bodies]
    if len(set(bid)) != len(bid):
        raise BadRequest("body の id が重複しています")
    for b in bodies:
        b["bbox"] = body_bbox(b)
        if b["mat"] and b["density"] is None:
            b["density"] = mat_by_id[b["mat"]]["density"]

    sl = project.get("sources")
    if sl is None and project.get("source"):
        sl = [project["source"]]
    if not isinstance(sl, list) or not sl:
        raise BadRequest("線源を 1 つ以上設定してください")
    if len(sl) > LIMITS["sources"]:
        raise BadRequest(f"線源は {LIMITS['sources']} 個までです")
    geo_box = _bbox_union([b["bbox"] for b in bodies])
    sources = [_validate_source(s, k, len(sl), geo_box) for k, s in enumerate(sl)]
    kind = srckinds.check_mix(sources)

    wd = project.get("world") or {}
    margin = _num(wd.get("margin", 10), "world の余白", 0, 1e5)

    tl = project.get("tallies") or []
    if not isinstance(tl, list) or len(tl) > LIMITS["tallies"]:
        raise BadRequest(f"タリーは {LIMITS['tallies']} 個までです")
    bodies_by_id = {b["id"]: b for b in bodies}
    sc = _source_bbox(sources[0])
    src_center = ((sc[0] + sc[1]) / 2, (sc[2] + sc[3]) / 2, (sc[4] + sc[5]) / 2)
    emax_default = 1e8 if kind == "cosmic" else 1e3
    tallies = [_validate_tally(t, k, bodies_by_id, geo_box, src_center, emax_default)
               for k, t in enumerate(tl)]

    # world: ジオメトリ・線源・タリー範囲を全部囲む
    boxes = [geo_box]
    for s in sources:
        boxes.append(_source_bbox(s))
    for t in tallies:
        if t["mesh"] == "xyz":
            boxes.append([t["x"]["min"], t["x"]["max"], t["y"]["min"], t["y"]["max"],
                          t["z"]["min"], t["z"]["max"]])
        elif t["mesh"] == "r-z":
            r = t["r"]["max"]
            boxes.append([t["x0"] - r, t["x0"] + r, t["y0"] - r, t["y0"] + r,
                          t["z"]["min"], t["z"]["max"]])
    u = _bbox_union(boxes)
    world = [u[0] - margin, u[1] + margin, u[2] - margin, u[3] + margin,
             u[4] - margin, u[5] + margin]
    if not wd.get("auto", True) and wd.get("bounds"):
        wb = [_coord(v, "world の範囲") for v in wd["bounds"]][:6]
        if len(wb) == 6 and all(wb[2 * k] < wb[2 * k + 1] for k in range(3)):
            world = wb

    geom_check = project.get("geom_check")
    return {"title": title, "params": params, "materials": materials, "bodies": bodies,
            "sources": sources, "tallies": tallies, "world": world, "geo_box": geo_box,
            "mat_by_id": mat_by_id, "geom_check": geom_check, "kind": kind,
            "extra": project.get("extra") or "",
            "omp": _num(pr.get("omp", 0), "OpenMP スレッド数", 0, 256, integer=True)}


def _source_bbox(s):
    st = s["s_type"]
    if st == 1:
        r = s["r0"]
        return [s["x0"] - r, s["x0"] + r, s["y0"] - r, s["y0"] + r, s["z0"], s["z1"]]
    if st == 2:
        return [s["x0"], s["x1"], s["y0"], s["y1"], s["z0"], s["z1"]]
    if st == 3:
        return [s["x0"] - s["x1"], s["x0"] + s["x1"], s["y0"] - s["y1"], s["y0"] + s["y1"],
                s["z0"] - s["z1"], s["z0"] + s["z1"]]
    if st == 9:
        r = s["r2"]
        return [s["x0"] - r, s["x0"] + r, s["y0"] - r, s["y0"] + r, s["z0"] - r, s["z0"] + r]
    if st == 13:
        r = s["r1"]
        return [s["x0"] - r, s["x0"] + r, s["y0"] - r, s["y0"] + r, s["z0"], s["z1"]]
    return None


def _wrap_cell(head, tokens, width=120):
    """[cell]/[surface] の継続行は先頭 5 桁以上の空白（# や \\ は使わない）。"""
    lines = []
    cur = head
    for tok in tokens:
        if len(cur) + 1 + len(tok) > width and cur.strip():
            lines.append(cur)
            cur = "      " + tok
        else:
            cur = f"{cur} {tok}" if cur else tok
    lines.append(cur)
    return lines


def _ascii(s):
    """入力ファイルのコメントに載せる文字列（PHITS の入力は ASCII にする）。"""
    s = re.sub(r"[^ -~]", "_", str(s))
    return s.replace("$", "_")


def _hex_to_hsb(color):
    r, g, b = (int(color[i:i + 2], 16) / 255 for i in (1, 3, 5))
    h, s, v = colorsys.rgb_to_hsv(r, g, b)
    # ANGEL の色相は標準 HSV と並びが違う（赤 1.0, 黄 0.8, 緑 0.6, シアン 0.4, 青 0.2, マゼンタ 0.067）
    if h <= 2 / 3:
        ah = 1 - 1.2 * h
    else:
        ah = 0.2 - 0.8 * (h - 2 / 3)
        if ah < 0.002:
            ah = 1.0 + ah if ah < 0 else 0.002
    ah = min(1.0, max(0.002, ah))
    return f"{{ {ah:.3f} {s:.3f} {v:.3f} }}"


def _cell_numbers(bodies):
    return {b["id"]: 100 + k + 1 for k, b in enumerate(bodies)}


def _energy_lines(e):
    if e["mode"] == "mono":
        return [f"       e0 = {fmt(e['e0']):<16}  # energy [MeV or MeV/n]"]
    if e["mode"] == "gauss":
        return ["   e-type = 2                 # gaussian energy distribution",
                f"      eg0 = {fmt(e['eg0']):<16}  # center [MeV]",
                f"      eg1 = {fmt(e['eg1']):<16}  # FWHM [MeV]",
                f"      eg2 = {fmt(e['eg2']):<16}  # lower cut [MeV]",
                f"      eg3 = {fmt(e['eg3']):<16}  # upper cut [MeV]"]
    return ["   e-type = 1                 # histogram (lower edge, weight)",
            f"       ne = {len(e['bins'])}",
            *[f"            {fmt(lo)}  {fmt(w)}" for lo, w in e["bins"]],
            f"            {fmt(e['emax'])}"]


def _source_section(v, warnings):
    """[Source]。RI・宇宙線は 1 つの設定から粒子ごとの <source> を並べる。"""
    kind, sources = v["kind"], v["sources"]
    per_second = kind in srckinds.PER_SECOND
    multi = per_second or len(sources) > 1
    planes = _source_planes(v["bodies"])
    P = v["params"]
    L = ["[ Source ]"]
    if per_second:
        L.append(f"  totfact = {srckinds.totfact(kind, sources):.8g}   # results are given per second")
    elif multi:
        L.append("  totfact = 1.0")
    for k, s in enumerate(sources):
        _shift_off_planes(s, k, planes, warnings)
        if s.get("warn"):
            warnings.append(s["warn"])
        if s["s_type"] in (1, 13) and s["z0"] == s["z1"] and s["r0" if s["s_type"] == 1 else "r1"] > 0 \
                and not isinstance(s["dir"], str) and abs(s["dir"]) < 0.5:
            warnings.append(f"線源 {k + 1}: 円盤は z 軸に垂直なので、横向きに飛ばすと薄い線のようなビームになります。"
                            "横向きの太いビームは「2: 直方体・長方形」で作ってください")
        for part in s["parts"] if per_second else [s["proj"]]:
            if multi:
                L.append(f"<source> = {'1.0' if per_second else fmt(s['ratio'])}")
            L.append(f"   s-type = {s['s_type']:>5}             # source shape")
            L.append(f"     proj = {part:<16}  # kind of incident particle")
            for key in S_TYPES[s["s_type"]]:
                L.append(f"   {key:>6} = {fmt(s[key]):<16}  # [cm]")
            d = s["dir"]
            L.append(f"      dir = {d if isinstance(d, str) else fmt(d):<16}  # direction cosine to +z (all: isotropic)")
            if "phi" in s:
                L.append(f"      phi = {fmt(s['phi']):<16}  # azimuth from +x [deg]")
            if "dom" in s:
                L.append(f"      dom = {fmt(s['dom']):<16}  # solid angle [deg]")
            if kind == "ri":
                L += srckinds.ri_lines(s, part, fmt)
            elif kind == "cosmic":
                L += srckinds.cosmic_lines(s, fmt)
            else:
                L += _energy_lines(s["energy"])
    L.append("")
    if kind == "cosmic" and P["negs"] != 2:
        warnings.append("宇宙線では、電子・光子の計算を「2: EGS5（高エネルギーまで）」にするのが推奨です（計算条件）")
    if kind == "ri" and P["negs"] not in (1, 2):
        warnings.append("放射性物質の線源では、電子・光子の計算を「1: EGS5」にするのが推奨です（計算条件）")
    return L


def unit_label(tally_type, unit, per_second=False):
    u = UNIT_LABELS.get(tally_type, {}).get(unit)
    return u.replace("/source", "/s") if u and per_second else u


def generate(project, mode="run"):
    """
    mode:
      run      通常の輸送計算
      gshow    icntl=7 で [T-Gshow] だけ（ジオメトリ確認）
      3dshow   icntl=11 で [T-3Dshow] だけ
    戻り値: (入力テキスト, メタ情報 dict)
    """
    v = validate(project)
    warnings = []
    L = []
    P = v["params"]
    bodies, world = v["bodies"], v["world"]
    cellno = _cell_numbers(bodies)
    per_second = v["kind"] in srckinds.PER_SECOND

    icntl = {"run": 0, "gshow": 7, "3dshow": 11}[mode]
    L += ["[ Title ]", v["title"], ""]
    L += ["[ Parameters ]",
          f" icntl    = {icntl:>11}     # (D=0) 0:transport 7:T-Gshow 11:T-3Dshow",
          f" maxcas   = {P['maxcas']:>11}     # (D=10) number of particles per one batch",
          f" maxbch   = {P['maxbch']:>11}     # (D=10) number of batches"]
    if P["negs"] != -1:
        L.append(f" negs     = {P['negs']:>11}     # (D=-1) -1:original photon 0:off 1:EGS5{' 2:EGS5(HE)' if P['negs'] == 2 else ''}")
    if P["e_mode"]:
        L.append(f" e-mode   = {P['e_mode']:>11}     # (D=0) event generator mode")
    if P["rseed"]:
        L.append(f" rseed    = {fmt(P['rseed']):>11}     # (D=0) initial random seed")
    if P["emin_n"] != 1e-10:
        L.append(f" emin(2)  = {fmt(P['emin_n']):>11}     # cut-off energy of neutron [MeV]")
    if v["kind"] == "cosmic":
        fast = [] if v["sources"][0]["cosmic"]["detail"] else srckinds.COSMIC_FAST
        for key, val, note in srckinds.COSMIC_PARAMS + fast:
            L.append(f" {key:<8} = {val:>11}     # {note}")
    L.append(f" file(6)  = {'phits.out':>11}     # (D=phits.out) summary output")
    L.append("")

    L += _source_section(v, warnings)

    # ---- [Material]
    used = sorted({b["mat"] for b in bodies if b["mat"]})
    if used:
        L.append("[ Material ]")
        for mid in used:
            m = v["mat_by_id"][mid]
            comp = "  ".join(f"{el} {fmt(r)}" for el, r in m["comp"])
            L.append(f"mat[{mid}]   {comp}   $ {m['name']}")
        L.append("")
        L.append("[ Mat Name Color ]")
        L.append("   mat   name            size   color")
        for mid in used:
            m = v["mat_by_id"][mid]
            L.append(f"   {mid:<4}  {m['name']:<14}  1      {_hex_to_hsb(m['color'])}")
        L.append("")

    # ---- [Surface]
    L.append("[ Surface ]")
    for k, b in enumerate(bodies):
        p = list(b["p"])
        if b["type"] == "ELL":
            p[6] = -abs(p[6])   # R<0: 中心・長軸ベクトル・短軸半径の形式
        L += _wrap_cell(f"{k + 1:>5}  {b['type']:<4}", [fmt(x) for x in p])
        L[-1] += f"   $ {_ascii(b['name'])}"
    L.append(f"{SURF_WORLD:>5}  RPP " + " ".join(fmt(x) for x in world) + "   $ world")
    L.append("")

    # ---- [Cell]
    L.append("[ Cell ]")
    for k, b in enumerate(bodies):
        toks = [f"-{k + 1}"]
        for j in range(k + 1, len(bodies)):
            if _bbox_overlap(b["bbox"], bodies[j]["bbox"]):
                toks.append(f"{j + 1}")
        if b["mat"]:
            head = f"{cellno[b['id']]:>5}  {b['mat']:>4}  {fmt(-b['density']):>10} "
        else:
            head = f"{cellno[b['id']]:>5}  {0:>4}  {'':>10} "
        L += _wrap_cell(head, toks)
        L[-1] += f"   $ {_ascii(b['name'])}"
    L += _wrap_cell(f"{CELL_VOID:>5}  {0:>4}  {'':>10} ",
                    [f"-{SURF_WORLD}"] + [str(k + 1) for k in range(len(bodies))])
    L[-1] += "   $ void inside the world"
    L.append(f"{CELL_OUT:>5}  {-1:>4}  {'':>10}  {SURF_WORLD}   $ outer void")
    L.append("")

    files = []
    if mode == "run":
        for k, t in enumerate(v["tallies"]):
            block, fn = _tally_block(t, k, bodies, cellno, warnings, P, v["kind"])
            L += block
            files.append({"file": fn, "type": t["type"], "axis": t["axis"],
                          "unit": unit_label(t["type"], t["unit"], per_second), "index": k})
            if t["mesh"] == "reg":
                files[-1]["regs"] = [next(b["name"] for b in bodies if b["id"] == x) for x in t["reg"]]
        if not v["tallies"]:
            # T-Track は必ず 1 つ入れる（crucial_notice）
            t = _validate_tally({"type": "t-track", "mesh": "xyz", "axis": "xz"},
                                0, {}, v["geo_box"], emax_default=1e8 if v["kind"] == "cosmic" else 1e3)
            block, fn = _tally_block(t, 0, bodies, cellno, warnings, P, v["kind"])
            L += block
            files.append({"file": fn, "type": "t-track", "axis": "xz",
                          "unit": unit_label("t-track", 1, per_second), "index": 0})
            warnings.append("タリーが無いので既定の [T-Track] (xz) を追加しました")
    elif mode == "gshow":
        views = (v.get("geom_check") or {}).get("views") or ["xz", "xy"]
        for k, ax in enumerate(views):
            _choice(ax, ["xz", "xy", "yz"], "gshow の向き")
            block, fn = _gshow_block(ax, v, k)
            L += block
            files.append({"file": fn, "type": "t-gshow", "axis": ax, "index": k})
    else:
        block, fn = _3dshow_block(v)
        L += block
        files.append({"file": fn, "type": "t-3dshow", "axis": "3d", "index": 0})

    L.append("[ End ]")
    text = "\n".join(L) + "\n"
    if mode == "run" and v["extra"]:
        from . import extra
        text, more, notes = extra.merge(text, v["extra"])
        warnings += notes
        for f in more:
            unit = (f["unit"] or "").replace("/source", "/s") if per_second else f["unit"]
            files.append({**f, "unit": unit, "index": len(files), "extra": True})
    if not v["extra"] and any(len(line) > 200 for line in text.splitlines()):
        raise BadRequest("入力ファイルの行が 200 文字を超えました（PHITS の制限）")
    tally_boxes = []
    for t in v["tallies"]:
        if t["mesh"] == "xyz":
            tally_boxes.append([t["x"]["min"], t["x"]["max"], t["y"]["min"], t["y"]["max"],
                                t["z"]["min"], t["z"]["max"]])
        elif t["mesh"] == "r-z":
            r = t["r"]["max"]
            tally_boxes.append([t["x0"] - r, t["x0"] + r, t["y0"] - r, t["y0"] + r,
                                t["z"]["min"], t["z"]["max"]])
        else:
            tally_boxes.append(None)
    meta = {"warnings": warnings, "files": files, "world": world, "geo_box": v["geo_box"],
            "tally_boxes": tally_boxes, "sources": v["sources"],
            "per_second": per_second,
            "maxbch": P["maxbch"], "maxcas": P["maxcas"], "omp": v["omp"],
            "cells": {b["id"]: cellno[b["id"]] for b in bodies}}
    return text, meta


def _mesh_lines(ax, m):
    return [f"   {ax}-type =    2            # {ax}-mesh is linear given by {ax}min, {ax}max and n{ax}",
            f"     {ax}min = {fmt(m['min']):<14}   # minimum value of {ax}-mesh points",
            f"     {ax}max = {fmt(m['max']):<14}   # maximum value of {ax}-mesh points",
            f"       n{ax} = {m['n']:<14}   # number of {ax}-mesh points"]


def _e_lines(e):
    if e["n"] == 1 and e["scale"] == "lin":
        return ["   e-type =    1            # e-mesh is given by the below data",
                "       ne =    1            # number of e-mesh points",
                f"            {fmt(e['min'])}  {fmt(e['max'])}"]
    et = 3 if e["scale"] == "log" else 2
    return [f"   e-type =    {et}            # e-mesh is {'log' if et == 3 else 'linear'} given by emin, emax and ne",
            f"     emin = {fmt(e['min']):<14}   # minimum value of e-mesh points",
            f"     emax = {fmt(e['max']):<14}   # maximum value of e-mesh points",
            f"       ne = {e['n']:<14}   # number of e-mesh points"]


def _deposit2_lines(t, fn):
    e = t["e"]
    L = []
    for i in (1, 2):
        L += [f"  e{i}-type =    2            # energy deposited in detector {i}, linear mesh",
              f"     emin = {fmt(e['min'])}", f"     emax = {fmt(e['max'])}", f"       ne = {e['n']}"]
    return L + ["     part = all", "     unit =    1", "     axis =  e12             # detector 1 x detector 2",
                "  2d-type =    4             # table of (e1, e2, number, r.err)",
                f"     file = {fn}", "   epsout =    0", ""]


def _tally_block(t, k, bodies, cellno, warnings, P, kind="beam"):
    tt, mesh, axis = t["type"], t["mesh"], t["axis"]
    fn = f"t{k + 1}_{tt[2:]}_{axis}.out"
    per_second = kind in srckinds.PER_SECOND
    L = [f"[ {TALLY_NAMES[tt]} ]"]
    if t["title"]:
        L.append(f"    title = {t['title']}")
    L.append(f"     mesh =  {mesh:<14}  # mesh type")
    if mesh == "xyz":
        for ax in "xyz":
            L += _mesh_lines(ax, t[ax])
    elif mesh == "r-z":
        L += [f"       x0 = {fmt(t['x0'])}", f"       y0 = {fmt(t['y0'])}"]
        L += _mesh_lines("r", t["r"])
        L += _mesh_lines("z", t["z"])
    else:
        regs = [str(cellno[b]) for b in t["reg"]]
        L.append(f"      reg = {' '.join(regs)}")
        if tt == "t-deposit" and t["unit"] in (0, 1, 5) or tt == "t-track" and t["unit"] in (1, 2, 3):
            L += ["   volume", "   non     reg      vol"]
            by_id = {b["id"]: b for b in bodies}
            for n, b in enumerate(t["reg"]):
                vol = body_volume(by_id[b])
                L.append(f"    {n + 1:<6} {cellno[b]:<8} {vol:.6e}")
            warnings.append(f"タリー {k + 1}: 体積は形状単体の値です（重なりで削られた分は考慮していません）")
    needs_event = P["negs"] not in (1, 2) and not P["e_mode"]
    if tt == "t-deposit2":
        if needs_event:
            warnings.append(f"タリー {k + 1}: 同時計数は e-mode=2 か EGS（negs=1/2）で使うのが推奨です")
        if kind == "ri":
            warnings.append(f"タリー {k + 1}: 放射性物質の線源は放射線を 1 本ずつ別々に飛ばすので、"
                            "1 回の崩壊で同時に出る 2 本（Co-60 の 2 本のガンマ線など）の同時計数は数えられません")
        return L + _deposit2_lines(t, fn), fn
    if "e" in t:
        L += _e_lines(t["e"])
    if tt == "t-deposit":
        L.append(f"   output = {t['output']:<14}   # {'deposit energy distribution' if t['output'] == 'deposit' else 'dose'}")
        if t["output"] == "deposit" and needs_event:
            warnings.append(f"タリー {k + 1}: 波高分布（output=deposit）は e-mode=1/2 か EGS（negs=1）で使うのが推奨です")
    if tt == "t-cross":
        L.append(f"   output = {t['output']}")
    L.append(f"     part = {' '.join(t['part'])}")
    L.append(f"     unit = {t['unit']:>4}             # {unit_label(tt, t['unit'], per_second)}")
    L.append(f"     axis = {axis:>4}             # axis of output")
    L.append(f"     file = {fn}")
    if t["gshow"] and mesh == "xyz" and axis in ("xy", "yz", "xz"):
        L.append(f"    gshow = {t['gshow']:>4}             # 0:no 1:bnd 2:bnd+mat 3:bnd+reg")
    L.append("   epsout =    1             # (D=0) generate eps file by ANGEL")
    L.append("")
    return L, fn


def _gshow_block(ax, v, k):
    w = v["world"]
    g = v["geo_box"]
    # 図の範囲はジオメトリ + 少しの余白
    pad = 0.05 * max(g[1] - g[0], g[3] - g[2], g[5] - g[4])
    box = [g[0] - pad, g[1] + pad, g[2] - pad, g[3] + pad, g[4] - pad, g[5] + pad]
    fn = f"gshow_{ax}.out"
    L = ["[ T-Gshow ]", f"    title = Geometry check ({ax})", "     mesh =  xyz"]
    for a in "xyz":
        lo, hi = box[2 * "xyz".index(a)], box[2 * "xyz".index(a) + 1]
        if a not in ax:
            c = (v.get("geom_check") or {}).get("slice", {}).get(a, (lo + hi) / 2)
            c = _coord(c, f"断面位置 {a}")
            L += [f"   {a}-type =    1", f"       n{a} =    1",
                  f"            {fmt(c - 1e-3)}  {fmt(c + 1e-3)}"]
        else:
            L += _mesh_lines(a, {"min": lo, "max": hi, "n": 200})
    L += [f"     axis = {ax}", f"     file = {fn}", "   output =    6             # bnd + color + region",
          "    resol =    2", "   epsout =    1", ""]
    return L, fn


def _3dshow_block(v):
    g = v["geo_box"]
    c = [(g[0] + g[1]) / 2, (g[2] + g[3]) / 2, (g[4] + g[5]) / 2]
    size = max(g[1] - g[0], g[3] - g[2], g[5] - g[4])
    gc = v.get("geom_check") or {}
    the = _num(gc.get("theta", 60), "視点の極角", 0, 180)
    phi = _num(gc.get("phi", 30), "視点の方位角", -360, 360)
    fn = "3dshow.out"
    L = ["[ T-3Dshow ]", "    title = Geometry check (3D)",
         "   output =    3",
         f"       x0 = {fmt(c[0])}", f"       y0 = {fmt(c[1])}", f"       z0 = {fmt(c[2])}",
         f"    e-the = {fmt(the)}", f"    e-phi = {fmt(phi)}", f"    e-dst = {fmt(size * 4)}",
         f"    l-the = {fmt(the + 20 if the <= 160 else the)}", f"    l-phi = {fmt(phi - 20)}",
         f"    l-dst = {fmt(size * 4)}",
         f"    w-wdt = {fmt(size * 1.4)}", f"    w-hgt = {fmt(size * 1.4)}",
         f"    w-dst = {fmt(size * 0.6)}",
         f"   heaven =    {_choice(gc.get('heaven', 'y'), ['x', 'y', 'z', '-x', '-y', '-z'], 'heaven')}",
         "     line =    1", "   shadow =    2", "    resol =    3",
         f"     file = {fn}", "   epsout =    1", ""]
    cut = gc.get("cutaway")
    if cut:
        # 断面より奥行き軸の負側（手前）を透過 box で切り欠いて中を見せる
        axes = {"xz": ("z", "x", "y"), "xy": ("x", "y", "z"), "yz": ("z", "y", "x")}
        h, vv, d = axes[_choice(cut.get("view", "xz"), list(axes), "切り欠きの向き")]
        idx = {"x": 0, "y": 1, "z": 2}
        pad = 0.05 * size + 1e-3
        lo = [g[0] - pad, g[2] - pad, g[4] - pad]
        hi = [g[1] + pad, g[3] + pad, g[5] + pad]
        depth = _coord(cut.get("slice", 0), "切り欠き位置") - lo[idx[d]]
        if depth > 0:
            b0 = list(lo)
            b1 = list(lo)
            b1[idx[h]] = hi[idx[h]]
            b2 = list(lo)
            b2[idx[vv]] = hi[idx[vv]]
            u = [b1[k] - b0[k] for k in range(3)]
            w = [b2[k] - b0[k] for k in range(3)]
            n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]
            if n[idx[d]] < 0:          # (b1-b0)x(b2-b0) が +d を向くように並べ替える
                b1, b2 = b2, b1

            def pt(p):
                return "  ".join(fmt(round(q, 6)) for q in p)
            L[-1:-1] = ["      box = 1",
                        f"      box   {pt(b0)}",
                        f"            {pt(b1)}",
                        f"            {pt(b2)}  {fmt(round(depth, 6))}"]
    return L, fn
