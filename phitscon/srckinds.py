"""
ビーム以外の線源: 放射性物質（e-type = 28）と宇宙線（e-type = 25, PARMA/EXPACS）。

どちらも 1 つの設定から粒子ごとの <source> を並べ、結果は「1 秒あたり」になる。
書き方は C:/phits/manual の [Source] 節に従う:
  - RI    各 <source> = 1.0、totfact = <source> の個数
  - 宇宙線  各 <source> = 1.0、totfact = pi r2^2、s-type = 9、dir = iso（+z が天頂）
"""

import datetime
import math
import re

from .util import BadRequest

KINDS = ["beam", "ri", "cosmic"]
PER_SECOND = ("ri", "cosmic")

RI_PARTS = ["photon", "electron", "positron", "alpha", "neutron"]
RI_RE = re.compile(r"^([A-Z][a-z]?)-(\d{1,3})m?$")            # Cs-137, Tc-99m
# よく使う核種と、主に出る放射線（画面の初期値）。ほかの核種も名前を入れれば使える
RI_LIBRARY = {
    "Cs-137": {"label": "セシウム137（662 keV のガンマ線）", "parts": ["photon", "electron"]},
    "Co-60": {"label": "コバルト60（1.17 と 1.33 MeV のガンマ線）", "parts": ["photon", "electron"]},
    "Na-22": {"label": "ナトリウム22（陽電子と 1.27 MeV）", "parts": ["photon", "positron"]},
    "K-40": {"label": "カリウム40（食品・肥料・人体）", "parts": ["photon", "electron"]},
    "Sr-90": {"label": "ストロンチウム90（ベータ線）", "parts": ["electron"]},
    "Am-241": {"label": "アメリシウム241（アルファ線と 60 keV）", "parts": ["alpha", "photon"],
               "daughters": False},   # 娘の Np-237 は半減期 214 万年。足すと光子が 1.6 倍になってしまう
    "Ra-226": {"label": "ラジウム226（子孫核種を含む）", "parts": ["alpha", "photon", "electron"]},
    "Ba-133": {"label": "バリウム133（356 keV など）", "parts": ["photon"]},
    "I-131": {"label": "ヨウ素131（364 keV など）", "parts": ["photon", "electron"]},
    "Tc-99m": {"label": "テクネチウム99m（141 keV、医療用）", "parts": ["photon"]},
}

COSMIC_PARTS = ["muon+", "muon-", "electron", "positron", "photon", "neutron", "proton"]
COSMIC_PLACES = {
    "tokyo": {"label": "東京（地上）", "lat": 35.7, "lon": 139.7, "alt": 0.0, "env": 2},
    "sendai": {"label": "仙台（地上）", "lat": 38.3, "lon": 140.9, "alt": 0.05, "env": 2},
    "fuji": {"label": "富士山頂（3.8 km）", "lat": 35.4, "lon": 138.7, "alt": 3.776, "env": 2},
    "plane": {"label": "東京の上空 10 km", "lat": 35.7, "lon": 139.7, "alt": 10.0, "env": 1},
    "equator": {"label": "赤道の海面（シンガポール付近）", "lat": 1.3, "lon": 103.8, "alt": 0.0, "env": 2},
}
# 宇宙線の計算で要るパラメータ（phits/sample/source/Cosmicray の例と同じ値）
COSMIC_PARAMS = [
    ("irqmd", "1", "JQMD-2.0"),
    ("mdbatima", "3000", "max database size of ATIMA"),
    ("maxbnk", "100000", "maximum bank memory length"),
    ("iMeVperU", "1", "unit of tally output is [MeV/u]"),
    ("esmax", "100000000.", "max energy/u for charged particle range"),
    ("nlost", "1000", "(D=10) number of allowed lost particles"),
]
# 高エネルギーのミューオンの反応。地上のミューオンが小さな装置を通るときの寄与はわずかだが、
# 準備に約 10 秒、1 個あたりの時間も数十倍かかるので、ふだんは省く（cosmic.detail で入れる）
COSMIC_FAST = [
    ("imubrm", "0", "(D=1) muon bremsstrahlung, off for speed"),
    ("imuppd", "0", "(D=1) muon pair production, off for speed"),
    ("imuint", "0", "(D=1) muon photonuclear reaction, off for speed"),
    ("imucap", "0", "(D=1) muon capture in nucleus, off for speed"),   # 鉛があると、これだけで数十倍かかる
]

# 材料に使える元素は U まで。線源の核種（煙感知器の Am-241 など）は、その先も使う
TRANSURANIC = "Np Pu Am Cm Bk Cf Es Fm".split()


def schema():
    return {"kinds": KINDS, "ri_parts": RI_PARTS, "ri_library": RI_LIBRARY,
            "cosmic_parts": COSMIC_PARTS, "cosmic_places": COSMIC_PLACES}


def _parts(v, allowed, what):
    if not isinstance(v, list) or not v:
        raise BadRequest(f"{what}: 飛ばす粒子を 1 つ以上選んでください")
    if any(p not in allowed for p in v):
        raise BadRequest(f"{what}: 使える粒子は {', '.join(allowed)} です")
    return [p for p in allowed if p in v]


def validate_ri(s, k, num, elements):
    what = f"線源 {k + 1}"
    nuc = str(s.get("nuclide") or "").strip()
    m = RI_RE.match(nuc)
    if not m or m.group(1) not in [*elements, *TRANSURANIC]:
        raise BadRequest(f"{what}: 核種は Cs-137 や Tc-99m のように入れてください")
    return {"nuclide": nuc,
            "activity": num(s.get("activity", 1000), f"{what} の放射能 [Bq]", 1e-6, 1e18),
            "parts": _parts(s.get("parts", ["photon"]), RI_PARTS, what),
            "daughters": bool(s.get("daughters", True))}


def validate_cosmic(s, k, num, geo_box):
    """宇宙線の設定と、図形全体を包む線源の球（中心・半径）を返す。"""
    what = f"線源 {k + 1}（宇宙線）"
    c = s.get("cosmic") or {}
    env = num(c.get("env", 2), f"{what} の環境", integer=True)
    if env not in (1, 2):
        raise BadRequest(f"{what}: 環境は 1（空中）か 2（地表）です")
    y, mo, d = (num(c.get(key, dflt), f"{what} の日付", lo, hi, integer=True)
                for key, dflt, lo, hi in (("year", 2025, 1951, 2100), ("month", 1, 1, 12), ("day", 1, 1, 31)))
    try:
        datetime.date(y, mo, d)
    except ValueError:
        raise BadRequest(f"{what}: {y}/{mo}/{d} という日付はありません")
    out = {"parts": _parts(s.get("parts", COSMIC_PARTS), COSMIC_PARTS, what),
           "env": env, "date": (y, mo, d), "detail": bool(c.get("detail", False)),
           "lat": num(c.get("lat", 35.7), f"{what} の緯度", -90, 90),
           "lon": num(c.get("lon", 139.7), f"{what} の経度", -180, 180),
           "alt": num(c.get("alt", 0), f"{what} の高度 [km]", 0, 80),
           "water": num(c.get("water", 0.15), f"{what} の地面の水分", 0, 1)}
    ctr = [(geo_box[2 * i] + geo_box[2 * i + 1]) / 2 for i in range(3)]
    half = math.sqrt(sum(((geo_box[2 * i + 1] - geo_box[2 * i]) / 2) ** 2 for i in range(3)))
    r = s.get("radius")
    warn = None
    if r in (None, ""):
        r = float(f"{half * 1.05:.4g}")
    else:
        r = num(r, f"{what} の半径", 1e-3, 1e6)
        if r < half:
            warn = (f"宇宙線を降らせる球（半径 {r:g} cm）が図形全体（{half:.4g} cm 必要）より小さいので、"
                    "はみ出した部分に当たる宇宙線が抜けます")
    return out, ctr, r, warn


def check_mix(sources):
    """RI・宇宙線は規格化が違うので、ほかの種類と混ぜない。"""
    kinds = {s["kind"] for s in sources}
    if len(kinds) > 1:
        raise BadRequest("ビーム・放射性物質・宇宙線は、1 つの計算で混ぜられません"
                         "（結果の「1 個あたり」と「1 秒あたり」が混ざるため）")
    kind = kinds.pop()
    if kind == "cosmic" and len(sources) > 1:
        raise BadRequest("宇宙線の線源は 1 つだけにしてください（粒子の種類は、その中で選べます）")
    return kind


def totfact(kind, sources):
    if kind == "cosmic":
        return math.pi * sources[0]["r2"] ** 2
    return float(sum(len(s["parts"]) for s in sources))


def ri_lines(s, part, fmt):
    """1 粒子ぶんの e-type = 28。"""
    L = ["   e-type = 28                # radioactive nuclide (result: per second)",
         "       ni = 1",
         f"            {s['nuclide']}  {fmt(s['activity'])}      $ activity [Bq]",
         f"    dtime = {'-10.' if s['daughters'] else '0.':<16}  # <0: with daughters in equilibrium, 0: without",
         "     norm = 0                 # (D=0) 0:/sec 1:/source"]
    if part == "photon":
        # 陽電子も飛ばすなら、消滅光子はその陽電子から出る（二重に数えない）
        L.append(f"  iannih  = {1 if 'positron' in s['parts'] else 0:<16}  # 0: with annihilation photons 1: without")
    return L


def cosmic_lines(s, fmt):
    c = s["cosmic"]
    y, m, d = c["date"]
    L = ["   e-type = 25                # cosmic ray (PARMA/EXPACS), zenith = +z (result: per second)",
         f"    icenv = {c['env']:<16}  # 1: in the air 2: on the ground",
         f"   icyear = {y}", f"  icmonth = {m}", f"    icday = {d}",
         f"     alti = {fmt(c['alt']):<16}  # altitude [km]",
         f"     glat = {fmt(c['lat']):<16}  # latitude [deg]",
         f"    glong = {fmt(c['lon']):<16}  # longitude [deg]"]
    if c["env"] == 2:
        L.append(f"  environ = {fmt(c['water']):<16}  # water fraction in ground")
    return L
