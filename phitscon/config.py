"""
設定の読み込み。

優先順位: config.json > 環境変数 > 既定値。
config.json はリポジトリ直下に置く（config.example.json をコピーして編集）。
"""

import os
import sys
from pathlib import Path

from .util import read_json

ROOT = Path(__file__).resolve().parent.parent
IS_WIN = sys.platform.startswith("win")

DEFAULTS = {
    "phits_path": None,       # None なら $PHITSPATH、それも無ければ OS ごとの既定
    "phits_exe": None,        # None なら bin/ から自動検出
    "runs_dir": "runs",       # 相対パスはリポジトリ基準
    "ghostscript": None,      # None なら PATH と既定の場所を探す
    "plot_python": None,      # matplotlib の入った Python。None ならサーバと同じもの
    "max_concurrent": 2,
    "omp_threads": 0,         # 0 = OpenMP 版を使わない（シングル版）
    "host": "127.0.0.1",
    "port": 8766,
    "allowed_hosts": [],      # LAN に出すとき、localhost・PC 名・IP アドレス以外で開く名前
    "run_timeout_s": 0,       # 0 = 無制限
}


def _default_phits_path():
    env = os.environ.get("PHITSPATH")
    if env:
        return env
    if IS_WIN:
        return "C:/phits"
    for cand in (Path.home() / "phits", Path("/opt/phits"), Path("/usr/local/phits")):
        if cand.exists():
            return str(cand)
    return str(Path.home() / "phits")


def load():
    cfg = dict(DEFAULTS)
    user = read_json(ROOT / "config.json", {}) or {}
    for k, v in user.items():
        if k in DEFAULTS and not k.startswith("_"):
            cfg[k] = v
    if not cfg["phits_path"]:
        cfg["phits_path"] = _default_phits_path()
    cfg["phits_path"] = Path(cfg["phits_path"]).expanduser()
    runs = Path(cfg["runs_dir"]).expanduser()
    cfg["runs_dir"] = runs if runs.is_absolute() else (ROOT / runs)
    if os.environ.get("PHITSCON_MAX_CONCURRENT"):
        cfg["max_concurrent"] = int(os.environ["PHITSCON_MAX_CONCURRENT"])
    cfg["max_concurrent"] = max(1, int(cfg["max_concurrent"]))
    cfg["omp_threads"] = max(0, int(cfg["omp_threads"]))
    if isinstance(cfg["allowed_hosts"], str):
        cfg["allowed_hosts"] = [cfg["allowed_hosts"]]
    return cfg


CFG = load()
