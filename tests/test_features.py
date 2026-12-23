"""線源の種類・同時計数・書き足す文・新しい材料のテスト。"""

import copy
import json
import math
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from phitscon import extra, inpgen, materials, outparse, srckinds  # noqa: E402
from phitscon.util import BadRequest  # noqa: E402
from tests.test_inpgen import SAMPLE, section  # noqa: E402

RI = {"kind": "ri", "nuclide": "Cs-137", "activity": 1000, "parts": ["photon"],
      "s_type": 1, "x0": 0, "y0": 0, "z0": -30, "z1": -30, "r0": 0, "r1": 0, "dir": "all"}
COSMIC = {"kind": "cosmic", "parts": ["muon+", "muon-"], "cosmic": {"lat": 35.7, "lon": 139.7, "alt": 0}}


def project(sources=None, **kw):
    p = copy.deepcopy(SAMPLE)
    if sources is not None:
        p["sources"] = copy.deepcopy(sources)
    p.update(kw)
    return p


class Base(unittest.TestCase):
    def bad(self, p, word=""):
        with self.assertRaises(BadRequest) as cm:
            inpgen.generate(p)
        self.assertIn(word, str(cm.exception))


class TestSources(Base):
    def test_presets_generate(self):
        for f in sorted((ROOT / "presets").glob("*.json")):
            with self.subTest(f.name):
                text, meta = inpgen.generate(json.loads(f.read_text(encoding="utf-8"))["project"])
                text.encode("ascii")
                self.assertEqual(meta["warnings"] and [w for w in meta["warnings"] if "ずらしました" not in w], [])

    def test_ri(self):
        text, meta = inpgen.generate(project([{**RI, "parts": ["photon", "electron"]}, RI]))
        s = section(text, "Source")
        self.assertEqual(s.count("e-type = 28"), 3)
        self.assertRegex(s, r"totfact = 3\b")            # <source> の数だけ掛けて 1 秒あたりにする
        self.assertRegex(s, r"Cs-137\s+1000")
        self.assertTrue(meta["per_second"])
        self.assertTrue(all("/source" not in f["unit"] for f in meta["files"]))

    def test_ri_positron_does_not_double_count_annihilation(self):
        lines = lambda parts: "\n".join(srckinds.ri_lines(
            {"nuclide": "Na-22", "activity": 1.0, "daughters": True, "parts": parts}, "photon", str))
        self.assertRegex(lines(["photon"]), r"iannih\s+= 0")
        self.assertRegex(lines(["photon", "positron"]), r"iannih\s+= 1")

    def test_cosmic_sphere_and_normalization(self):
        text, meta = inpgen.generate(project([COSMIC]))
        src = meta["sources"][0]
        s = section(text, "Source")
        self.assertEqual(s.count("e-type = 25"), 2)
        self.assertEqual(s.count("dir = iso"), 2)
        tot = float(s.split("totfact =")[1].split()[0])
        self.assertAlmostEqual(tot / (math.pi * src["r1"] ** 2), 1, places=5)
        self.assertEqual(src["r1"], src["r2"])

    def test_cosmic_fast_switch(self):
        for key in ("imuint", "imucap"):
            self.assertRegex(inpgen.generate(project([COSMIC]))[0], rf"(?m)^ *{key} *= *0\b")
        slow = copy.deepcopy(COSMIC)
        slow["cosmic"]["detail"] = True
        self.assertNotRegex(inpgen.generate(project([slow]))[0], "imuint|imucap")

    def test_cosmic_small_radius_warns(self):
        _, meta = inpgen.generate(project([{**COSMIC, "radius": 1}]))
        self.assertTrue(any("小さい" in w for w in meta["warnings"]))

    def test_rejects(self):
        beam = SAMPLE["sources"][0]
        self.bad(project([beam, RI]), "混ぜられません")
        self.bad(project([COSMIC, COSMIC]), "1 つだけ")
        self.bad(project([{**RI, "nuclide": "Cs-137\n file = x"}]))
        self.bad(project([{**RI, "activity": -1}]))
        self.bad(project([{**RI, "parts": []}]))
        self.bad(project([{**COSMIC, "cosmic": {"year": 2025, "month": 2, "day": 30}}]), "日付")

    def test_sideways_beam(self):
        s = {**SAMPLE["sources"][0], "dir": 0, "phi": 90}
        self.assertRegex(section(inpgen.generate(project([s]))[0], "Source"), r"phi = 90")


class TestCoincidence(Base):
    def test_generate(self):
        ids = [b["id"] for b in SAMPLE["bodies"]]
        t = {"type": "t-deposit2", "reg": ids[:2], "e": {"max": 20, "n": 40}}
        text, meta = inpgen.generate(project(tallies=[t]))
        self.assertIn("[ T-Deposit2 ]", text)
        self.assertEqual(len(meta["files"][0]["regs"]), 2)
        for reg in (ids[:1], [ids[0]] * 2, [ids[0], "nope"], ["", ids[0]], None):
            self.bad(project(tallies=[{**t, "reg": reg}]))

    @staticmethod
    def table(etype, first, edges):
        head = "\n".join(f"  e{k}-type =    {etype}\n$    data = ( e(i), i = 1, ne + 1 )\n{edges}\n     file = x" for k in (1, 2))
        a, b = first
        rows = "\n".join(f"  {x:.4E}  {y:.4E}  {v:.4E}  0.1000"
                         for y, x, v in ((a, a, 1), (a, b, 2), (b, a, 3), (b, b, 4)))
        return f"{head}\n#  e1           e2           number      r.err\n{rows}\n\n"

    def test_edges(self):
        # PHITS は、等間隔のビンでは中央、任意のビンでは下端を表に書く。境界は見出しから取る
        for name, text, want in (
                ("center", self.table(2, (0.25, 0.75), "$  0.0E+00  5.0E-01  1.0E+00"), [0, 0.5]),
                ("lower", self.table(1, (0, 0.5), "   0.0E+00  5.0E-01  2.0E+00"), [0, 0.5]),
                ("no header", self.table(2, (0.25, 0.75), ""), [0, 0.5])):
            with self.subTest(name):
                b = outparse.parse(text)["blocks"][0]
                self.assertTrue(b["coincidence"])
                self.assertEqual(b["e1"], want)
                self.assertEqual(b["e2"], want)
                self.assertEqual(b["z"], [[1, 2], [3, 4]])     # 行 = 検出器 2、列 = 検出器 1


class TestExtra(Base):
    def test_templates(self):
        cell = "101"
        for t in extra.TEMPLATES:
            with self.subTest(t["id"]):
                text, meta = inpgen.generate(project(extra=t["text"].replace("{cell}", cell)))
                self.assertEqual(text.count("[ End ]"), 1)
                self.assertLess(text.rindex(f" {cell} "), text.index("[ End ]"))

    def test_parameters_are_merged(self):
        text, _ = inpgen.generate(project(extra="[ Parameters ]\n negs = 0\n igmuppd = 1\n"))
        self.assertEqual(text.count("[ Parameters ]"), 1)
        self.assertEqual(len([x for x in text.splitlines() if x.split()[:1] == ["negs"]]), 1)
        self.assertIn("igmuppd = 1", text)

    def test_source_replaces_and_warns(self):
        text, meta = inpgen.generate(project(extra="[ Source ]\n s-type = 1\n proj = neutron\n"))
        self.assertEqual(text.count("[ Source ]"), 1)
        self.assertTrue(any("[ Source ]" in w for w in meta["warnings"]))

    def test_rejects(self):
        for x in ("[ Cell ]\n 1 0 -1", "[ S u r f a c e ]\n 1 so 1", "[ End ]", "maxcas = 1",
                  "[ Parameters ]\n maxcas = 1", "[ Parameters ]\n file(6) = a.out",
                  "[ T-Track ]\n file = ../x.out", "[ T-Track ]\n file = C:/x.out",
                  "infl: {../secret.inp}", "[ T-Track ]\ninfl: {C:/secret.inp}"):
            with self.subTest(x):
                self.bad(project(extra=x))
        used = inpgen.generate(project())[1]["files"][0]["file"]
        self.bad(project(extra=f"[ T-Track ]\n file = {used}\n"), "重なって")


class TestMaterials(unittest.TestCase):
    def test_scintillators(self):
        for k in ("plastic_scint", "nai", "csi", "bgo"):
            self.assertIn(k, materials.LIBRARY)


if __name__ == "__main__":
    unittest.main()
