"""
組み込み材料ライブラリ。

comp は PHITS の [Material] にそのまま並べる (元素, 比) の組。
正の比は原子数比、負の比は質量比（PHITS の約束どおり）。
density は g/cm^3。[Cell] には -density として書く。

出典:
  水・ポリエチレン・PMMA・シンチレータなど単純な化合物は化学式から。
  シンチレータと石英の密度は PHITS 付属の predefined_material と同じ値。
  砂の密度は乾いた砂のおよその値（詰まり方で変わる）。
  空気・コンクリート・軟組織・骨は NIST / PNNL-15870 Rev.1 の質量組成を丸めたもの。
"""

LIBRARY = {
    "water":    {"label": "水 (H2O)", "density": 1.0,
                 "comp": [["H", 2], ["O", 1]], "color": "#9cc8e6"},
    "air":      {"label": "空気 (乾燥, 海面)", "density": 0.001205,
                 "comp": [["C", -0.000124], ["N", -0.755268], ["O", -0.231781], ["Ar", -0.012827]],
                 "color": "#e9f1f5"},
    "concrete": {"label": "普通コンクリート", "density": 2.3,
                 "comp": [["H", -0.010], ["C", -0.001], ["O", -0.529107], ["Na", -0.016],
                          ["Mg", -0.002], ["Al", -0.033872], ["Si", -0.337021], ["K", -0.013],
                          ["Ca", -0.044], ["Fe", -0.014]],
                 "color": "#cdbf9f"},
    "lead":     {"label": "鉛 (Pb)", "density": 11.35, "comp": [["Pb", 1]], "color": "#8d8f96"},
    "iron":     {"label": "鉄 (Fe)", "density": 7.874, "comp": [["Fe", 1]], "color": "#a8746a"},
    "aluminum": {"label": "アルミニウム (Al)", "density": 2.699, "comp": [["Al", 1]], "color": "#c9ccd1"},
    "copper":   {"label": "銅 (Cu)", "density": 8.96, "comp": [["Cu", 1]], "color": "#c98a55"},
    "tungsten": {"label": "タングステン (W)", "density": 19.3, "comp": [["W", 1]], "color": "#5f6670"},
    "graphite": {"label": "黒鉛 (C)", "density": 1.7, "comp": [["C", 1]], "color": "#55555a"},
    "polyethylene": {"label": "ポリエチレン (CH2)", "density": 0.94,
                     "comp": [["C", 1], ["H", 2]], "color": "#f1e7c8"},
    "borated_pe": {"label": "ホウ素入りポリエチレン (B 5 wt%)", "density": 0.95,
                   "comp": [["H", -0.1356], ["C", -0.8144], ["B", -0.05]], "color": "#e3d9a6"},
    "pmma":     {"label": "PMMA (アクリル)", "density": 1.19,
                 "comp": [["C", 5], ["H", 8], ["O", 2]], "color": "#cfe7e0"},
    "silicon":  {"label": "シリコン (Si)", "density": 2.33, "comp": [["Si", 1]], "color": "#7b8aa6"},
    "nai":      {"label": "NaI", "density": 3.667, "comp": [["Na", 1], ["I", 1]], "color": "#b9a8d8"},
    "plastic_scint": {"label": "プラスチックシンチレータ (C9H10)", "density": 1.032,
                      "comp": [["C", 9], ["H", 10]], "color": "#7fb2f0"},
    "csi":      {"label": "CsI（シンチレータ）", "density": 4.51, "comp": [["Cs", 1], ["I", 1]], "color": "#a7c4a0"},
    "bgo":      {"label": "BGO（シンチレータ）", "density": 7.13,
                 "comp": [["Bi", 4], ["Ge", 3], ["O", 12]], "color": "#d9c27a"},
    "quartz":   {"label": "石英 (SiO2)", "density": 2.32, "comp": [["Si", 1], ["O", 2]], "color": "#d8cfe0"},
    "sand":     {"label": "砂 (SiO2、すき間を含む)", "density": 1.6, "comp": [["Si", 1], ["O", 2]], "color": "#dcc48e"},
    "ice":      {"label": "氷 (H2O)", "density": 0.917, "comp": [["H", 2], ["O", 1]], "color": "#c9e6f5"},
    "tissue":   {"label": "軟組織 (ICRU)", "density": 1.06,
                 "comp": [["H", -0.102], ["C", -0.143], ["N", -0.034], ["O", -0.708],
                          ["Na", -0.002], ["P", -0.003], ["S", -0.003], ["Cl", -0.002],
                          ["K", -0.003]],
                 "color": "#f0b8a8"},
    "bone":     {"label": "骨 (皮質骨 ICRU)", "density": 1.92,
                 "comp": [["H", -0.034], ["C", -0.155], ["N", -0.042], ["O", -0.435],
                          ["Na", -0.001], ["Mg", -0.002], ["P", -0.103], ["S", -0.003],
                          ["Ca", -0.225]],
                 "color": "#eee6d3"},
}

# PHITS が自然存在比で展開できる元素記号（Z=1..92）
ELEMENTS = (
    "H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn "
    "Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce "
    "Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn "
    "Fr Ra Ac Th Pa U"
).split()


def public_library():
    return {k: {"label": v["label"], "density": v["density"], "comp": v["comp"],
                "color": v["color"]} for k, v in LIBRARY.items()}
