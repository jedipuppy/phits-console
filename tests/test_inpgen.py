"""inpgen の検証と生成のテスト。  python -m unittest discover -s tests"""

import copy
import json
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from phitscon import inpgen  # noqa: E402
from phitscon.util import BadRequest  # noqa: E402

SAMPLE = json.loads((ROOT / "tests" / "sample_project.json").read_text(encoding="utf-8"))


def section(text, name):
    m = re.search(r"\[ " + re.escape(name) + r" \]\n(.*?)(?=\n\[ )", text, re.S)
    return m.group(1) if m else ""


class TestGenerate(unittest.TestCase):
    def test_sample_generates_ascii(self):
        text, meta = inpgen.generate(SAMPLE)
        text.encode("ascii")
        self.assertTrue(all(len(line) <= 200 for line in text.splitlines()))
        for s in ("Parameters", "Source", "Material", "Surface", "Cell", "T-Track"):
            self.assertIn(f"[ {s} ]", text)
        self.assertEqual(len(meta["files"]), 4)

    def test_painter_rule_cells(self):
        text, _ = inpgen.generate(SAMPLE)
        cells = section(text, "Cell")
        # 後ろの body（2: 円柱、3: 球）はどちらも phantom と重なるので phantom から除かれる
        self.assertRegex(cells, r"101\s+1\s+-1\.\s+-1 2 3")
        self.assertRegex(cells, r"102\s+2\s+-11\.35\s+-2\b")
        self.assertRegex(cells, r"103\s+0\s+-3\b")          # mat 0 は密度なしの真空
        self.assertRegex(cells, r"900\s+0\s+-999 1 2 3")
        self.assertRegex(cells, r"901\s+-1\s+999")

    def test_bbox_pruning(self):
        p = copy.deepcopy(SAMPLE)
        p["bodies"].append({"id": "far", "type": "SPH", "p": [100, 0, 0, 1], "mat": 1})
        text, _ = inpgen.generate(p)
        first = [line for line in section(text, "Cell").splitlines() if line.strip().startswith("101")][0]
        self.assertNotIn(" 4", first.split("$")[0])   # 離れた球は phantom の式に入らない

    def test_no_hash_or_c_comments_in_cell_surface(self):
        text, _ = inpgen.generate(SAMPLE)
        for name in ("Cell", "Surface"):
            for line in section(text, name).splitlines():
                self.assertNotIn("#", line)
                self.assertFalse(line.lstrip().lower().startswith("c "))

    def test_source_shifted_off_surface(self):
        text, meta = inpgen.generate(SAMPLE)
        self.assertIn("z0 = -20.001", text)
        self.assertTrue(any("ずらしました" in w for w in meta["warnings"]))

    def test_world_encloses_everything(self):
        _, meta = inpgen.generate(SAMPLE)
        w = meta["world"]
        for b in meta["tally_boxes"]:
            if b:
                for k in range(3):
                    self.assertLessEqual(w[2 * k], b[2 * k])
                    self.assertGreaterEqual(w[2 * k + 1], b[2 * k + 1])

    def test_default_track_tally_added(self):
        p = copy.deepcopy(SAMPLE)
        p["tallies"] = []
        text, meta = inpgen.generate(p)
        self.assertIn("[ T-Track ]", text)
        self.assertEqual(meta["files"][0]["type"], "t-track")

    def test_geometry_check_modes(self):
        text, _ = inpgen.generate(SAMPLE, mode="gshow")
        self.assertIn("icntl    =           7", text)
        self.assertIn("[ T-Gshow ]", text)
        p = dict(SAMPLE, geom_check={"cutaway": {"view": "xz", "slice": 0}})
        text, _ = inpgen.generate(p, mode="3dshow")
        self.assertIn("icntl    =          11", text)
        self.assertIn("box = 1", text)

    def test_angel_hue_mapping(self):
        self.assertEqual(inpgen._hex_to_hsb("#ff0000"), "{ 1.000 1.000 1.000 }")
        self.assertEqual(inpgen._hex_to_hsb("#00ff00"), "{ 0.600 1.000 1.000 }")
        self.assertEqual(inpgen._hex_to_hsb("#0000ff"), "{ 0.200 1.000 1.000 }")

    def test_presets_generate(self):
        for f in sorted((ROOT / "presets").glob("*.json")):
            with self.subTest(preset=f.name):
                d = json.loads(f.read_text(encoding="utf-8"))
                inpgen.generate(d["project"])


class TestValidation(unittest.TestCase):
    def bad(self, mutate):
        p = copy.deepcopy(SAMPLE)
        mutate(p)
        with self.assertRaises(BadRequest):
            inpgen.generate(p)

    def test_rejects_inverted_rpp(self):
        self.bad(lambda p: p["bodies"][0].__setitem__("p", [10, -10, -10, 10, -20, 20]))

    def test_rejects_unknown_material(self):
        self.bad(lambda p: p["bodies"][0].__setitem__("mat", 42))

    def test_rejects_non_ascii_title(self):
        self.bad(lambda p: p.__setitem__("title", "水ファントム"))

    def test_rejects_unknown_particle(self):
        self.bad(lambda p: p["sources"][0].__setitem__("proj", "file=../../etc"))

    def test_rejects_injection_in_numbers(self):
        self.bad(lambda p: p["parameters"].__setitem__("maxcas", "10\nfile(6)=x"))

    def test_rejects_mixed_ratio_signs(self):
        self.bad(lambda p: p["materials"].append(
            {"id": 3, "lib": "custom", "comp": [["H", 2], ["O", -0.5]], "density": 1}))

    def test_rejects_empty_geometry(self):
        self.bad(lambda p: p.__setitem__("bodies", []))


if __name__ == "__main__":
    unittest.main()
