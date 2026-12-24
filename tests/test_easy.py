"""「かんたん」画面のテスト。選べる条件を全部組み立てて、入力ファイルにできるか確かめる。

easy_recipes.js を node で動かす（node が無ければ飛ばす。サーバや画面を使うのに node はいらない）。
"""

import json
import re
import shutil
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from phitscon import inpgen, srckinds  # noqa: E402

RECIPES = ROOT / "static" / "assets" / "easy_recipes.js"
NODE = shutil.which("node")

SCRIPT = r"""
const fs = await import("node:fs");
const input = JSON.parse(fs.readFileSync(0, "utf8"));
const src = fs.readFileSync(input.recipes, "utf8");
const R = await import("data:text/javascript;base64," + Buffer.from(src).toString("base64"));
const schema = input.schema, projects = [];
for (const t of R.THEMES) {
  const seen = new Set();
  const add = (q, level) => {
    const p = R.normalize(t, q, schema), key = JSON.stringify([p, level]);
    if (seen.has(key)) return;
    seen.add(key);
    const project = R.buildProject(t, p, level, schema);
    projects.push({ label: `${t.id} L${level} ${JSON.stringify(p)}`, project, text: t.describe(p, null, schema), next: t.next(p).filter(Boolean).map(([, patch]) => {
      const q2 = R.normalize(t, { ...p, ...patch }, schema);
      return { patch, changed: JSON.stringify(q2) !== JSON.stringify(p), kept: Object.keys(patch).every(k => q2[k] === patch[k]) }; }) });
  };
  const values = c => c.kind === "choice" ? c.options.map(o => o[0]) : c.values;
  for (const level of [0, 1, 2]) add(t.defaults, level);
  // 2 つの条件の組み合わせまでを、全部ためす
  for (const a of t.controls(R.normalize(t, {}, schema), schema).filter(Boolean)) for (const va of values(a)) {
    const p = R.normalize(t, { ...t.defaults, [a.key]: va, ...(a.also ? a.also(va) : {}) }, schema);
    for (const b of t.controls(p, schema).filter(Boolean)) for (const vb of values(b)) add({ ...p, [b.key]: vb }, 0);
  }
}
const y = Array(100).fill(0); y[50] = 10;
const x = y.map((_, i) => (i + 0.5) * 0.01), sum = a => a.reduce((s, v) => s + v, 0);
const blk = { e1: [0, 0.5, 1], e2: [0, 0.5], z: [[1, 2, 4], [8, 16, 32]], err: [[0, 0, 0], [0, 0.5, 0.25]] };
const depth = Array.from({ length: 100 }, (_, i) => i);
console.log(JSON.stringify({ projects,
  blur: sum(R.broaden(x, y, 0.1)), blurPeak: Math.max(...R.broaden(x, y, 0.1)),
  coin: R.coincidenceSum(blk, 0.5, 0.5), single: R.coincidenceSum(blk, 0.5, -1)[0],
  fall: R.falloff(depth, depth.map(z => z < 50 ? 1 : z < 60 ? 5 : 0), 0.5),
  flat: R.falloff(depth, depth.map(() => 1), 0.5).depth,
  edge: R.comptonEdge(0.662), pm: [R.pm(1414.4, 28.02), R.pm(0.0183, 0.0183), R.pm(39.3, 0.55), R.pm(100, 0)],
  broken: R.THEMES.map(t => JSON.stringify(R.normalize(t, { ray: "x", e: "y", t: null, place: 3, det: [] }, schema)) === JSON.stringify(R.normalize(t, {}, schema))),
}));
"""


@unittest.skipUnless(NODE, "node が無いので飛ばす")
class TestEasy(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        r = subprocess.run([NODE, "--input-type=module", "-e", SCRIPT], capture_output=True,
                           input=json.dumps({"recipes": str(RECIPES), "schema": inpgen.schema()}).encode("utf-8"))
        if r.returncode:
            raise AssertionError(r.stderr.decode("utf-8", "replace"))
        cls.out = json.loads(r.stdout.decode("utf-8"))

    def test_every_choice_generates(self):
        self.assertGreater(len(self.out["projects"]), 500)
        for q in self.out["projects"]:
            with self.subTest(q["label"]):
                text, meta = inpgen.generate(q["project"])
                self.assertEqual(meta["warnings"], [])
                self.assertIn("[ Source ]", re.sub(r"\[\s*Source\s*\]", "[ Source ]", text, flags=re.I))
                self.assertTrue(q["text"])
                self.assertNotIn("undefined", q["text"])

    def test_histories_are_bounded(self):
        for q in self.out["projects"]:
            pr = q["project"]["parameters"]
            self.assertEqual(pr["maxbch"], 10, q["label"])     # 進み具合を 10 回に分けて出す
            self.assertLessEqual(pr["maxcas"] * 10, 5_200_000, q["label"])
            self.assertGreaterEqual(pr["maxcas"] * 10, 1000, q["label"])

    def test_suggestions_change_something(self):
        for q in self.out["projects"]:
            for n in q["next"]:
                self.assertTrue(n["changed"] and n["kept"], (q["label"], n))

    def test_reading(self):
        o = self.out
        self.assertAlmostEqual(o["blur"], 10, places=6)        # ぼかしても、総数は変わらない
        self.assertLess(o["blurPeak"], 10)
        self.assertEqual(o["coin"][0], 48)
        self.assertAlmostEqual(o["coin"][1], (8 ** 2 + 8 ** 2) ** 0.5)
        self.assertEqual(o["single"], 54)
        self.assertEqual(o["fall"]["peak"], 50)
        self.assertAlmostEqual(o["fall"]["depth"], 59.5)
        self.assertIsNone(o["flat"])
        self.assertAlmostEqual(o["edge"], 0.4777, places=3)
        self.assertEqual([q["v"] for q in o["pm"]], ["1,410", "0.02", "39.3", "100"])
        self.assertTrue(all(o["broken"]))


class TestAmericium(unittest.TestCase):
    def test_library_nuclides_are_accepted(self):
        for n, v in srckinds.RI_LIBRARY.items():
            with self.subTest(n):
                p = {"sources": [{"kind": "ri", "nuclide": n, "activity": 1000, "parts": v["parts"],
                                  "s_type": 1, "x0": 0, "y0": 0, "z0": -9, "z1": -9, "r0": 0, "r1": 0, "dir": "all"}],
                     "materials": [{"id": 1, "lib": "water"}],
                     "bodies": [{"id": "b1", "type": "SPH", "p": [0, 0, 0, 3], "mat": 1}],
                     "tallies": [{"type": "t-track", "mesh": "reg", "axis": "eng", "reg": ["b1"], "part": ["photon"], "unit": 1}]}
                inpgen.generate(p)
        self.assertFalse(srckinds.RI_LIBRARY["Am-241"]["daughters"])   # Np-237 から先は、ほとんど育っていない


@unittest.skipUnless(NODE, "node が無いので飛ばす")
class TestFirstScreen(unittest.TestCase):
    """index.html の、最初に出す画面を決める短いスクリプト。"""

    def first(self, url_hash="", **saved):
        html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
        code = re.search(r"<body>\s*<script>(.*?)</script>", html, re.S).group(1)
        js = (f"const S = {json.dumps(saved)}, document = {{ body: {{ dataset: {{}} }} }}, location = {{ hash: {json.dumps(url_hash)} }},"
              f" localStorage = {{ getItem: k => S[k] ?? null }};\n{code}\nprocess.stdout.write(document.body.dataset.mode);")
        return subprocess.run([NODE, "--input-type=module", "-e", js], capture_output=True, check=True).stdout.decode()

    def test_detail_unless_chosen(self):
        self.assertEqual(self.first(), "detail")
        self.assertEqual(self.first(**{"phitscon.mode": "easy"}), "detail")      # 前の版が、開いただけで覚えたもの
        self.assertEqual(self.first(**{"phitscon.screen": "easy"}), "easy")      # 自分で切り替えたもの
        self.assertEqual(self.first("#easy"), "easy")
        self.assertEqual(self.first("#detail", **{"phitscon.screen": "easy"}), "detail")


if __name__ == "__main__":
    unittest.main()
