"""計算の記録のテスト。壊れたファイルを上書きしないことと、画面に伝わることを確かめる（PHITS は動かさない）。"""

import contextlib
import io
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from phitscon import jobs, util  # noqa: E402
from phitscon.util import BadRequest, BrokenRecord  # noqa: E402

PROJECT = json.loads((ROOT / "tests" / "sample_project.json").read_text(encoding="utf-8"))
DAMAGED = (b"", b"\0" * 300, b'{"status": "do', b"[]", b"\xff\xfe{}")     # 空・0 で埋まる・途中で切れる・形が違う・文字化け


class RecordCase(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.runs = Path(tmp.name)
        for k, v in (("RUNS", self.runs), ("STATE", self.runs / ".console")):
            p = mock.patch.object(jobs, k, v)      # 手元の runs/ には触らない
            p.start()
            self.addCleanup(p.stop)

    def make(self, name="a", **kw):
        jobs.prepare(name, PROJECT)
        jobs._write_job(self.runs / name, status="done", **kw)
        return self.runs / name

    def test_damaged_job_is_shown_and_kept(self):
        for i, raw in enumerate(DAMAGED):
            with self.subTest(raw=raw[:20]):
                d = self.make(f"r{i}", notes="大事なメモ")
                (d / "job.json").write_bytes(raw)
                info = jobs.run_info(d.name, full=True)
                self.assertEqual((info["status"], info["broken"]), ("broken", ["job.json"]))
                self.assertIsNotNone(info["project"])
                self.assertIn(d.name, [r["name"] for r in jobs.list_runs()])
                with self.assertRaises(BadRequest):
                    jobs.set_notes(d.name, "書き足し", [])
                with self.assertRaises(BadRequest):
                    jobs.cancel_run(d.name)
                self.assertEqual((d / "job.json").read_bytes(), raw)
                self.assertEqual(jobs.read_log(d.name, 0)["status"], "broken")

    def test_damaged_project_and_meta(self):
        d = self.make()
        for f in ("project.json", "meta.json"):
            (d / f).write_bytes(b"")
        info = jobs.run_info("a", full=True)
        self.assertEqual((info["status"], info["broken"]), ("done", ["project.json", "meta.json"]))
        self.assertIsNone(info["project"])
        self.assertIn("[ S o u r c e ]".replace(" ", "").lower(), jobs.read_inp("a")["text"].replace(" ", "").lower())

    def test_healthy_and_handwritten_runs_are_not_broken(self):
        d = self.make()
        self.assertEqual(jobs.run_info("a", full=True)["broken"], [])
        self.assertEqual(jobs.set_notes("a", "メモ", ["x"])["notes"], "メモ")
        (d / "project.json").unlink()          # 直接編集で実行したものには、はじめから無い
        self.assertEqual(jobs.run_info("a", full=True)["broken"], [])

    def test_unreadable_for_a_moment_is_not_overwritten(self):
        d = self.make(notes="大事なメモ")
        real, n = open, [0]

        def flaky(path, *a, **k):
            if str(path).endswith("job.json"):
                n[0] += 1
                if n[0] <= 2:
                    raise PermissionError(13, "使用中")
            return real(path, *a, **k)
        with mock.patch.object(util, "open", flaky, create=True):
            jobs._write_job(d, tags=["x"])
        self.assertEqual(json.loads((d / "job.json").read_text(encoding="utf-8"))["notes"], "大事なメモ")

    def test_damage_during_a_run_does_not_stop_the_queue(self):
        d = self.make()
        (d / "job.json").write_bytes(b"")
        proc = subprocess.Popen([sys.executable, "-c", ""])
        err = io.StringIO()
        with mock.patch.object(jobs, "_pump_queue") as pump, mock.patch.dict(jobs.RUNNING, {"a": proc}), \
                contextlib.redirect_stderr(err):
            jobs._wait_job("a", proc, io.BytesIO(), io.BytesIO())
            self.assertNotIn("a", jobs.RUNNING)
        pump.assert_called_once()
        self.assertIn("壊れている", err.getvalue())
        self.assertEqual((d / "job.json").read_bytes(), b"")

    def test_damaged_presets_are_kept(self):
        jobs.save_user_preset("一つめ", "", PROJECT)
        f = self.runs / ".console" / "presets.json"
        f.write_bytes(f.read_bytes()[:50])
        kept = f.read_bytes()
        for call in (lambda: jobs.save_user_preset("二つめ", "", PROJECT), lambda: jobs.delete_user_preset("x")):
            with self.assertRaises(BrokenRecord):
                call()
        self.assertEqual(f.read_bytes(), kept)
        self.assertTrue(all(p["builtin"] for p in jobs.load_presets()))

    def test_written_to_disk_before_replacing(self):
        calls = []
        with mock.patch.object(util.os, "fsync", side_effect=lambda fd: calls.append("fsync")), \
                mock.patch.object(util.os, "replace", side_effect=lambda a, b: calls.append("replace")):
            util.write_json(self.runs / "x.json", {"a": 1})
        self.assertEqual(calls, ["fsync", "replace"])


if __name__ == "__main__":
    unittest.main()
