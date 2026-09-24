"""ANGEL 形式の .out パーサのテスト。PHITS の lecture 出力があればそれも読む。"""

import os
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from phitscon import outparse  # noqa: E402

ONE_D = """x: z [cm]
y: Dose [Gy/source]
p: xlin ylog afac(0.8) form(0.9)
h: n            x            y(all     ),hh0l n
#  z-lower      z-upper        all       r.err
  -1.0000E+00   0.0000E+00   1.0000E-10  0.1000
   0.0000E+00   1.0000E+00   2.0000E-10  0.0500


'no. =  1,  ir =  1'
"""

TWO_D = """'no. =  1,  ie =  1,  iy =  1'
x: z [cm]
y: x [cm]
p: zlog
hc:  y =   1.0     to  -1.0     by  2.0     ; x =  -1.0     to   1.0     by  2.0     ;
  1.000E+00  2.000E+00  3.000E+00  4.000E+00
z: xorg(1.03)
hc: y= 0.005 to 0.995 by 0.01 ; x= 0.5 to 0.5 by 1 ;
 1  2  3
"""

MULTI = """x: Energy [MeV]
y: Flux
h: n            x            y(proton  ),hh0l n y(neutron ),hh0dr n
   1.0E+00   2.0E+00   1.0E-03  0.1   2.0E-03  0.2
"""


class TestParse(unittest.TestCase):
    def test_1d(self):
        b = outparse.parse(ONE_D)["blocks"]
        self.assertEqual(len(b), 1)
        self.assertEqual(b[0]["x"], [-1.0, 0.0])
        self.assertEqual(b[0]["x_hi"], [0.0, 1.0])
        self.assertEqual(b[0]["series"][0]["y"], [1e-10, 2e-10])
        self.assertEqual(b[0]["series"][0]["err"], [0.1, 0.05])
        self.assertEqual(b[0]["page"], "no. =  1,  ir =  1")
        self.assertTrue(b[0]["log"])

    def test_2d_skips_colorbar(self):
        b = outparse.parse(TWO_D)["blocks"]
        self.assertEqual(len(b), 1)
        self.assertEqual((b[0]["nx"], b[0]["ny"]), (2, 2))
        self.assertEqual(b[0]["z"], [[1.0, 2.0], [3.0, 4.0]])
        self.assertEqual(b[0]["page"], "no. =  1,  ie =  1,  iy =  1")

    def test_multiple_series(self):
        b = outparse.parse(MULTI)["blocks"][0]
        self.assertEqual([s["name"] for s in b["series"]], ["proton", "neutron"])
        self.assertEqual(b["series"][1]["err"], [0.2])

    def test_lecture_outputs(self):
        lec = Path(os.environ.get("PHITSPATH") or "C:/phits") / "lecture"
        files = sorted(lec.rglob("*.out"))[:40] if lec.exists() else []
        if not files:
            self.skipTest("PHITS の lecture が見つかりません")
        parsed = 0
        for f in files:
            if f.name in ("phits.out", "batch.out"):
                continue
            for blk in outparse.parse_file(f)["blocks"]:
                if blk["kind"] == "2d":
                    self.assertEqual(len(blk["z"]), blk["ny"])
                    self.assertTrue(all(len(r) == blk["nx"] for r in blk["z"]))
                parsed += 1
        self.assertGreater(parsed, 0)


if __name__ == "__main__":
    unittest.main()
