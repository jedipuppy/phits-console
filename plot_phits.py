#!/usr/bin/env python3
"""
PHITS の出力を画像にする CLI（サーバから subprocess で呼ぶ。単体でも使える）。

  python plot_phits.py eps2png  --gs gswin64c --dpi 150 a.eps b.eps ...
      ANGEL の eps を png にする。横向き（90 度回転）の図は正立させる。
      Pillow が無ければ回転せずに出力する。

  python plot_phits.py tally --input t1_track_xz.out --output-dir plots [--format png]
        [--log|--linear] [--cmap viridis] [--vmin 1e-6 --vmax 1] [--dpi 150] [--csv]
      .out を読み直して matplotlib で描く。

  python plot_phits.py compare --input a/t2.out --label a --input b/t2.out --label b
        --output-dir out
      1D の結果を重ね描きする。

matplotlib の図のラベルは英語にしている（日本語フォントが無い環境でも崩れないように）。
"""

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from phitscon import outparse  # noqa: E402

LANDSCAPE_RE = re.compile(rb"TR\s+90\.0+\s+rotate")


def eps_is_landscape(path):
    with open(path, "rb") as f:
        head = f.read(8192)
    return bool(LANDSCAPE_RE.search(head))


def eps2png(gs, eps, dpi=150):
    eps = Path(eps)
    png = eps.with_suffix(".png")
    # ANGEL の eps は %%BoundingBox: (atend) なので EPSCrop が効かず、gs の既定用紙になる。
    # Linux の既定は Letter で上端（回転後の右端）が切れるので、ANGEL と同じ A4 を指定する。
    cmd = [gs, "-q", "-dSAFER", "-dBATCH", "-dNOPAUSE", "-dEPSCrop", "-sPAPERSIZE=a4",
           "-dTextAlphaBits=4", "-dGraphicsAlphaBits=4",
           "-sDEVICE=png16m", f"-r{int(dpi)}", "-o", str(png), str(eps)]
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    if r.returncode != 0 or not png.exists():
        return {"eps": eps.name, "ok": False, "error": (r.stderr or r.stdout)[-800:]}
    rotated = False
    if eps_is_landscape(eps):
        try:
            from PIL import Image
            with Image.open(png) as im:
                im.rotate(-90, expand=True).save(png)
            rotated = True
        except ImportError:
            pass
    return {"eps": eps.name, "png": png.name, "ok": True, "rotated": rotated}


def cmd_eps2png(a):
    res = [eps2png(a.gs, e, a.dpi) for e in a.files]
    print(json.dumps(res))
    return 0 if all(r["ok"] for r in res) else 1


def _setup_mpl():
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    plt.rcParams.update({"font.size": 10, "axes.grid": True, "grid.alpha": 0.3,
                         "figure.dpi": 100})
    return plt


def _clean_label(s):
    return s.replace("^", "").replace("{", "").replace("}", "").strip()


def plot_block(plt, blk, out, fmt, a, title=None):
    import numpy as np
    from matplotlib.colors import LogNorm, Normalize
    fig, ax = plt.subplots(figsize=(a.width, a.height))
    if blk["kind"] == "2d":
        z = np.array(blk["z"], dtype=float)
        x0, x1, y0, y1 = blk["x0"], blk["x1"], blk["y0"], blk["y1"]
        dx, dy = abs(blk["dx"]), abs(blk["dy"])
        if y0 > y1:            # 1 行目が上端
            z = z[::-1]
            y0, y1 = y1, y0
        extent = [x0 - dx / 2, x1 + dx / 2, y0 - dy / 2, y1 + dy / 2]
        use_log = a.log if a.log is not None else blk.get("log", True)
        pos = z[z > 0]
        if use_log and pos.size:
            vmax = a.vmax or pos.max()
            vmin = a.vmin or max(pos.min(), vmax * 1e-6)
            norm = LogNorm(vmin=vmin, vmax=vmax)
            z = np.where(z > 0, z, np.nan)
        else:
            norm = Normalize(vmin=a.vmin if a.vmin is not None else np.nanmin(z),
                             vmax=a.vmax if a.vmax is not None else np.nanmax(z))
        im = ax.imshow(z, origin="lower", extent=extent, aspect="equal",
                       cmap=a.cmap, norm=norm, interpolation="nearest")
        if a.boundary and blk.get("boundary"):
            from matplotlib.collections import LineCollection
            segs = [((s[0], s[1]), (s[2], s[3])) for s in blk["boundary"]]
            ax.add_collection(LineCollection(segs, colors="k", linewidths=0.5, alpha=0.7))
        ax.set_xlim(extent[0], extent[1])
        ax.set_ylim(extent[2], extent[3])
        ax.grid(False)
        cb = fig.colorbar(im, ax=ax)
        cb.set_label(_clean_label(a.zlabel or ""))
    else:
        x = np.array(blk["x"], dtype=float)
        use_log = a.log if a.log is not None else blk.get("log", True)
        for s in blk["series"]:
            y = np.array([v if v is not None else np.nan for v in s["y"]], dtype=float)
            err = np.array([v if v is not None else 0 for v in s["err"]], dtype=float) * y
            if blk.get("edges"):
                xh = np.array(blk["x_hi"], dtype=float)
                xs = np.concatenate([[x[0]], xh])
                ax.stairs(y, xs, label=s["name"])
                ax.errorbar((x + xh) / 2, y, yerr=err, fmt="none", elinewidth=0.8, alpha=0.6)
            else:
                ax.errorbar(x, y, yerr=err, marker="o", ms=3, label=s["name"])
        if use_log:
            ax.set_yscale("log")
        if a.xlog:
            ax.set_xscale("log")
        if len(blk["series"]) > 1:
            ax.legend()
    ax.set_xlabel(_clean_label(blk.get("xlabel", "")))
    ax.set_ylabel(_clean_label(blk.get("ylabel", "")) if blk["kind"] == "1d"
                  else _clean_label(blk.get("ylabel", "")))
    if title:
        ax.set_title(title, fontsize=10)
    fig.tight_layout()
    fig.savefig(out, format=fmt, dpi=a.dpi)
    plt.close(fig)


def cmd_tally(a):
    plt = _setup_mpl()
    src = Path(a.input)
    res = outparse.parse_file(src)
    outdir = Path(a.output_dir)
    outdir.mkdir(parents=True, exist_ok=True)
    made = []
    blocks = res["blocks"][: a.max_pages]
    for i, blk in enumerate(blocks):
        stem = src.stem + (f"_p{i + 1}" if len(blocks) > 1 else "") + "_mpl"
        out = outdir / f"{stem}.{a.format}"
        plot_block(plt, blk, out, a.format, a, title=blk.get("page"))
        made.append(out.name)
        if a.csv:
            csv = outdir / f"{stem}.csv"
            with open(csv, "w", encoding="utf-8") as f:
                if blk["kind"] == "2d":
                    f.write(f"# x0={blk['x0']} dx={blk['dx']} y0={blk['y0']} dy={blk['dy']}\n")
                    for row in blk["z"]:
                        f.write(",".join(f"{v:.6e}" for v in row) + "\n")
                else:
                    names = [s["name"] for s in blk["series"]]
                    head = ["x_lo", "x_hi"] if blk.get("edges") else ["x"]
                    f.write(",".join(head + sum(([n, n + "_relerr"] for n in names), [])) + "\n")
                    for k in range(len(blk["x"])):
                        row = [blk["x"][k]] + ([blk["x_hi"][k]] if blk.get("edges") else [])
                        for s in blk["series"]:
                            row += [s["y"][k], s["err"][k]]
                        f.write(",".join("" if v is None else f"{v:.6e}" for v in row) + "\n")
            made.append(csv.name)
    print(json.dumps({"files": made}))
    return 0


def cmd_compare(a):
    import numpy as np
    plt = _setup_mpl()
    if len(a.label) != len(a.input):
        a.label = [Path(p).parent.name for p in a.input]
    fig, ax = plt.subplots(figsize=(a.width, a.height))
    xlabel = ylabel = ""
    for path, lab in zip(a.input, a.label):
        res = outparse.parse_file(path)
        blk = next((b for b in res["blocks"] if b["kind"] == "1d"), None)
        if not blk:
            continue
        xlabel, ylabel = blk["xlabel"], blk["ylabel"]
        x = np.array(blk["x"], dtype=float)
        for s in blk["series"][: a.max_series]:
            y = np.array([v if v is not None else np.nan for v in s["y"]], dtype=float)
            name = lab if len(blk["series"]) == 1 else f"{lab} {s['name']}"
            if blk.get("edges"):
                ax.stairs(y, np.concatenate([[x[0]], blk["x_hi"]]), label=name)
            else:
                ax.plot(x, y, marker="o", ms=3, label=name)
    if a.log is not False:
        ax.set_yscale("log")
    if a.xlog:
        ax.set_xscale("log")
    ax.set_xlabel(_clean_label(xlabel))
    ax.set_ylabel(_clean_label(ylabel))
    ax.legend(fontsize=8)
    fig.tight_layout()
    outdir = Path(a.output_dir)
    outdir.mkdir(parents=True, exist_ok=True)
    out = outdir / f"compare.{a.format}"
    fig.savefig(out, format=a.format, dpi=a.dpi)
    print(json.dumps({"files": [out.name]}))
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    e = sub.add_parser("eps2png")
    e.add_argument("--gs", required=True)
    e.add_argument("--dpi", type=int, default=150)
    e.add_argument("files", nargs="+")
    e.set_defaults(func=cmd_eps2png)

    def common(p):
        p.add_argument("--output-dir", required=True)
        p.add_argument("--format", choices=["png", "pdf", "svg"], default="png")
        p.add_argument("--dpi", type=int, default=150)
        p.add_argument("--width", type=float, default=6.4)
        p.add_argument("--height", type=float, default=4.8)
        g = p.add_mutually_exclusive_group()
        g.add_argument("--log", dest="log", action="store_true", default=None)
        g.add_argument("--linear", dest="log", action="store_false")
        p.add_argument("--xlog", action="store_true")

    t = sub.add_parser("tally")
    t.add_argument("--input", required=True)
    common(t)
    t.add_argument("--cmap", default="viridis")
    t.add_argument("--vmin", type=float)
    t.add_argument("--vmax", type=float)
    t.add_argument("--zlabel", default="")
    t.add_argument("--no-boundary", dest="boundary", action="store_false")
    t.add_argument("--csv", action="store_true")
    t.add_argument("--max-pages", type=int, default=12)
    t.set_defaults(func=cmd_tally)

    c = sub.add_parser("compare")
    c.add_argument("--input", action="append", required=True)
    c.add_argument("--label", action="append", default=[])
    c.add_argument("--max-series", type=int, default=4)
    common(c)
    c.set_defaults(func=cmd_compare)

    a = ap.parse_args(argv)
    return a.func(a)


if __name__ == "__main__":
    sys.exit(main())
