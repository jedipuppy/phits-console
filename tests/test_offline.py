"""ネットが無い所でも画面と 3D が使えることのテスト（読みこむ先を調べるだけで、ブラウザは使わない）。"""

import json
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

STATIC = ROOT / "static"
FONTS = ("https://fonts.googleapis.com", "https://fonts.gstatic.com")


def tags(html, name):
    return re.findall(rf"<{name}\b[^>]*>", html)


class OfflineCase(unittest.TestCase):
    def test_import_map_points_to_bundled_files(self):
        html = (STATIC / "index.html").read_text(encoding="utf-8")
        imports = json.loads(re.search(r'<script type="importmap">(.*?)</script>', html, re.S).group(1))["imports"]
        for name, path in imports.items():
            self.assertTrue(path.startswith("./assets/"), path)
            self.assertTrue((STATIC / path).is_file(), path)
        used = set()
        for js in (STATIC / "assets").rglob("*.js"):
            for m in re.findall(r"""(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"'\n]+)["']""", js.read_text(encoding="utf-8")):
                if m.startswith("."):
                    self.assertTrue((js.parent / m).is_file(), f"{js.name}: {m}")
                else:
                    used.add(m)
        self.assertEqual(used, set(imports))

    def test_only_fonts_come_from_outside_and_never_block(self):
        for page in (STATIC / "index.html", ROOT / "plan.html"):
            html = page.read_text(encoding="utf-8")
            for tag in tags(html, "script") + tags(html, "link") + tags(html, "img"):
                m = re.search(r'(?:src|href)="(https?://[^"]+)"', tag)
                if not m:
                    continue
                self.assertTrue(m.group(1).startswith(FONTS), tag)
                if 'rel="stylesheet"' in tag:      # これが無いと、読み終わるまで画面が出ない
                    self.assertIn('media="print"', tag)


if __name__ == "__main__":
    unittest.main()
