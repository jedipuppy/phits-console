"""
実行の管理: キュー、起動、キャンセル、後処理（eps → png）、履歴。

1 回の実行 = runs/<name>/ の 1 ディレクトリ:
  project.json  UI から来た設定（再実行・比較の元）
  phits.inp     inpgen が作った入力
  meta.json     inpgen のメタ情報（タリーのファイル名、警告など）
  job.json      状態（queued / running / post / done / failed / cancelled）
  phits.in      stdin に渡す "file=phits.inp"
  run.log       PHITS の標準出力
  *.out *.eps *.png  タリー出力と ANGEL の図
  plots/        matplotlib の図

PHITS は入力エラーでも終了コード 0 を返すので、ログの "Error" とバッチ数で成否を判定する。
"""

import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import zipfile
from pathlib import Path

from . import inpgen, outparse, platform_, rawinp
from .config import CFG, ROOT
from .util import (BadRequest, BrokenRecord, dir_size, is_broken, now_iso, read_json, read_record,
                   write_json)

RUNS = CFG["runs_dir"]
STATE = RUNS / ".console"
GEOM = RUNS / ".geomcheck"
COMPARE = RUNS / ".compare"
PLOT_SCRIPT = ROOT / "plot_phits.py"

NAME_RE = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$")
FILE_RE = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_.+-]{0,127}$")
SERVE_EXT = {".png", ".eps", ".out", ".inp", ".csv", ".pdf", ".svg", ".json", ".txt", ".log"}
BATCH_RE = re.compile(rb"bat\[\s*(\d+)\]\s*ncas\s*=\s*([\d.Ee+]+)")
ERROR_RE = re.compile(r"(?:\*\*\s*)?\bError\b.*", re.I)

LOCK = threading.Lock()
RUNNING = {}   # name -> Popen
QUEUE = []     # [name]


# ---------------------------------------------------------------- 環境

def plot_python():
    p = CFG.get("plot_python")
    return p or sys.executable


_ENV_CACHE = {}


def python_has_mpl(py):
    if py not in _ENV_CACHE:
        try:
            r = subprocess.run([py, "-c", "import matplotlib, numpy; print(matplotlib.__version__)"],
                               capture_output=True, text=True, timeout=60)
            _ENV_CACHE[py] = r.stdout.strip() if r.returncode == 0 else None
        except Exception:
            _ENV_CACHE[py] = None
    return _ENV_CACHE[py]


def phits_exe(omp=None):
    omp = CFG["omp_threads"] if omp is None else omp
    return platform_.find_phits_exe(CFG["phits_path"], CFG["phits_exe"], omp)


def ghostscript():
    return platform_.find_ghostscript(CFG["ghostscript"])


def env_info():
    exe = phits_exe()
    gs = ghostscript()
    py = plot_python()
    xs = Path(CFG["phits_path"]) / "XS"
    try:
        du = shutil.disk_usage(str(RUNS if RUNS.exists() else ROOT))
        disk = {"total": du.total, "free": du.free}
    except OSError:
        disk = None
    return {
        "os": platform_.os_label(),
        "phits_path": str(CFG["phits_path"]),
        "phits_exe": str(exe) if exe else None,
        "phits_exe_omp": str(platform_.find_phits_exe(CFG["phits_path"], None, 1) or ""),
        "xs_dir": xs.is_dir(),
        "ghostscript": str(gs) if gs else None,
        "plot_python": py,
        "matplotlib": python_has_mpl(py),
        "runs_dir": str(RUNS),
        "running": sorted(RUNNING),
        "queued": list(QUEUE),
        "max_concurrent": CFG["max_concurrent"],
        "omp_threads": CFG["omp_threads"],
        "cpu_count": os.cpu_count(),
        "disk": disk,
        "server_time": now_iso(),
    }


# ---------------------------------------------------------------- 名前・パス

def check_name(name):
    if not isinstance(name, str) or not NAME_RE.match(name):
        raise BadRequest("名前は英数字・_ . - で 64 文字以内にしてください")
    return name


def run_dir(name):
    return RUNS / check_name(name)


def safe_file(base, fn):
    """base 直下（または plots/ 直下）のファイルだけを返す。"""
    parts = fn.split("/")
    if len(parts) > 2 or (len(parts) == 2 and parts[0] != "plots"):
        raise BadRequest("forbidden")
    if not all(FILE_RE.match(p) for p in parts):
        raise BadRequest("forbidden")
    p = (base / fn).resolve()
    if base.resolve() not in p.parents:
        raise BadRequest("forbidden")
    if p.suffix.lower() not in SERVE_EXT:
        raise BadRequest("forbidden")
    if not p.is_file():
        raise FileNotFoundError(fn)
    return p


def unique_name(base):
    check_name(base)
    if not (RUNS / base).exists():
        return base
    for i in range(2, 1000):
        n = f"{base}-{i}"
        if not (RUNS / n).exists():
            return n
    raise BadRequest("同名の実行が多すぎます")


# ---------------------------------------------------------------- 起動

def _write_job(d, **kw):
    """記録に書き足す。壊れていたら BrokenRecord（上書きしない）。"""
    job = read_record(d / "job.json", {})
    job.update(kw)
    write_json(d / "job.json", job)
    return job


def _encode_inp(text):
    """PHITS に渡すバイト列。ASCII ならそのまま、日本語入りは Windows では cp932、他は UTF-8。"""
    if text.isascii():
        return text.encode("ascii")
    if os.name == "nt":
        try:
            return text.encode("cp932")
        except UnicodeEncodeError:
            pass
    return text.encode("utf-8")


def decode_inp(raw):
    for enc in ("utf-8", "cp932"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def prepare(name, project, extra=None, raw=None):
    """入力を作ってディレクトリに書く（まだ起動しない）。

    raw = (text, meta) のときは project を使わず、その入力をそのまま書く（直接編集・アップロード）。
    """
    if raw:
        text, meta = raw
    else:
        text, meta = inpgen.generate(project)
    d = RUNS / name
    if d.exists():
        raise FileExistsError(name)
    d.mkdir(parents=True)
    if not raw:
        write_json(d / "project.json", project)
    (d / "phits.inp").write_bytes(_encode_inp(text).replace(b"\r\n", b"\n"))
    write_json(d / "meta.json", meta)
    (d / "phits.in").write_text("file=phits.inp\n", encoding="ascii")
    job = {"name": name, "status": "queued", "queued": now_iso(),
           "warnings": meta["warnings"], "maxbch": meta["maxbch"], "maxcas": meta["maxcas"],
           "omp": meta["omp"], "title": meta["title"] if raw else project.get("title", "")}
    if raw:
        job["raw"] = True
    if extra:
        job.update(extra)
    write_json(d / "job.json", job)
    return job


def start_run(name, project, extra=None, raw=None):
    check_name(name)
    if not phits_exe():
        raise BadRequest(f"PHITS の実行ファイルが見つかりません（{CFG['phits_path']}/bin）")
    with LOCK:
        job = prepare(name, project, extra, raw)
        QUEUE.append(name)
        _pump_queue()
        return read_json(RUNS / name / "job.json", job)


def start_raw_run(name, text):
    """手書き・アップロードの .inp をそのまま実行する。"""
    return start_run(name, None, raw=rawinp.scan(text))


def read_inp(name):
    """実行に使った入力ファイルの中身（エディタに読み戻す用）。"""
    p = run_dir(name) / "phits.inp"
    if not p.is_file():
        raise FileNotFoundError(name)
    return {"name": name, "text": decode_inp(p.read_bytes()),
            "raw": bool((read_json(p.parent / "job.json", {}) or {}).get("raw"))}


def _launch(name):
    d = RUNS / name
    job = read_record(d / "job.json", {})
    omp = int(job.get("omp") or 0) or CFG["omp_threads"]
    exe = phits_exe(omp)
    cmd = [str(exe)]
    log = open(d / "run.log", "ab")
    stdin = open(d / "phits.in", "rb")
    try:
        proc = subprocess.Popen(cmd, cwd=d, stdin=stdin, stdout=log, stderr=subprocess.STDOUT,
                                env=platform_.phits_env(CFG["phits_path"], omp),
                                **platform_.popen_kwargs())
    except Exception as e:
        log.close()
        stdin.close()
        _write_job(d, status="failed", error=f"起動に失敗しました: {e}", finished=now_iso())
        return
    _write_job(d, status="running", started=now_iso(), pid=proc.pid, cmd=cmd,
               exe=str(exe), omp_threads=omp)
    RUNNING[name] = proc
    threading.Thread(target=_wait_job, args=(name, proc, log, stdin), daemon=True).start()
    timeout = CFG.get("run_timeout_s") or 0
    if timeout:
        def _kill():
            if RUNNING.get(name) is proc and proc.poll() is None:
                try:
                    _write_job(d, timed_out=True)
                finally:
                    platform_.kill_tree(proc.pid)
        t = threading.Timer(timeout, _kill)
        t.daemon = True
        t.start()


def _pump_queue():
    """LOCK を持った状態で呼ぶ。"""
    while QUEUE and len(RUNNING) < CFG["max_concurrent"]:
        name = QUEUE.pop(0)
        try:
            _launch(name)
        except BrokenRecord as e:      # 待っている間に記録が壊れた。次の計算へ進む
            print(f"!! {name}: {e}", file=sys.stderr)


def _wait_job(name, proc, log, stdin):
    try:
        _finish_job(name, proc, log, stdin)
    except BrokenRecord as e:      # 計算中に記録が壊れた。結果のファイルは残っている
        print(f"!! {name}: {e}", file=sys.stderr)


def _finish_job(name, proc, log, stdin):
    rc = proc.wait()
    for f in (log, stdin):
        try:
            f.close()
        except Exception:
            pass
    d = RUNS / name
    with LOCK:
        RUNNING.pop(name, None)
        job = read_json(d / "job.json", {}) or {}
        cancelled = job.get("status") == "cancelled"
        try:
            _write_job(d, status="cancelled" if cancelled else "post", exit_code=rc)
        finally:
            _pump_queue()
    if cancelled:
        _write_job(d, finished=now_iso())
        return
    verdict = judge(d, rc, job)
    try:
        post = postprocess(d)
    except Exception as e:  # 後処理の失敗で計算結果を捨てない
        post = {"error": f"{e.__class__.__name__}: {e}"}
    _write_job(d, finished=now_iso(), post=post, **verdict)


def judge(d, rc, job):
    """終了コードとログから成否を決める。"""
    text = ""
    try:
        text = (d / "run.log").read_text(encoding="utf-8", errors="replace")
    except OSError:
        pass
    errors = []
    lines = text.splitlines()
    for i, line in enumerate(lines):
        if ERROR_RE.search(line) and "error summary" not in line.lower():
            errors.append("\n".join(l.rstrip() for l in lines[i:i + 3]))
    batches = [int(m.group(1)) for m in BATCH_RE.finditer(text.encode("utf-8", "replace"))]
    done_b = max(batches) if batches else 0
    summary = {}
    try:
        summary = outparse.summarize_phits_out(
            (d / "phits.out").read_text(encoding="utf-8", errors="replace"))
    except OSError:
        pass
    ok = rc == 0 and "Program is finished" in text and (done_b >= (job.get("maxbch") or 1))
    out = {"status": "done" if ok else "failed", "batches_done": done_b, "summary": summary}
    if job.get("timed_out"):
        out["status"] = "failed"
        out["error"] = "タイムアウトで止めました"
    elif errors:
        out["error"] = "\n\n".join(errors[:5])
        if not ok:
            out["status"] = "failed"
    elif not ok:
        tail = "\n".join(l for l in lines[-6:] if l.strip())
        out["error"] = f"PHITS が途中で終了しました（終了コード {rc}、完了バッチ {done_b}）" + \
            (f"\n--- ログの末尾 ---\n{tail}" if tail else "")
    return out


# ---------------------------------------------------------------- 後処理

def eps_to_png(paths, dpi=150):
    """eps → png。plot 用 Python（Pillow 付き）があれば回転も任せる。"""
    gs = ghostscript()
    if not gs or not paths:
        return {"ok": False, "error": "Ghostscript が見つかりません" if not gs else "eps がありません",
                "files": []}
    py = plot_python()
    try:
        r = subprocess.run([py, str(PLOT_SCRIPT), "eps2png", "--gs", str(gs), "--dpi", str(dpi),
                            *[str(p) for p in paths]], capture_output=True, text=True, timeout=600)
        res = json.loads(r.stdout.strip().splitlines()[-1]) if r.stdout.strip() else []
        return {"ok": r.returncode == 0, "files": res, "stderr": r.stderr[-2000:]}
    except Exception as e:
        # plot 用 Python が使えなければ gs だけで（回転なし）
        out = []
        for p in paths:
            png = Path(p).with_suffix(".png")
            rr = subprocess.run([str(gs), "-q", "-dSAFER", "-dBATCH", "-dNOPAUSE", "-dEPSCrop",
                                 "-sPAPERSIZE=a4", "-sDEVICE=png16m", f"-r{dpi}", "-o", str(png), str(p)],
                                capture_output=True, text=True, timeout=120)
            out.append({"eps": Path(p).name, "png": png.name, "ok": rr.returncode == 0,
                        "rotated": False})
        return {"ok": all(o["ok"] for o in out), "files": out, "note": str(e)}


def postprocess(d):
    eps = sorted(d.glob("*.eps"))
    res = eps_to_png(eps)
    return {"png": [f["png"] for f in res.get("files", []) if f.get("ok")],
            "eps_error": None if res.get("ok") else res.get("error") or res.get("stderr")}


def make_plots(name, opts):
    """matplotlib の図（plots/）。opts は許可リストで検証する。"""
    d = run_dir(name)
    meta = read_json(d / "meta.json", {}) or {}
    files = [f["file"] for f in meta.get("files", [])]
    want = opts.get("files") or files
    if not isinstance(want, list) or any(w not in files for w in want):
        raise BadRequest("対象のタリーファイルが不正です")
    argv_extra = []
    fmt = opts.get("format", "png")
    if fmt not in ("png", "pdf", "svg"):
        raise BadRequest("format は png / pdf / svg です")
    argv_extra += ["--format", fmt]
    if opts.get("scale") == "log":
        argv_extra.append("--log")
    elif opts.get("scale") == "linear":
        argv_extra.append("--linear")
    if opts.get("xlog"):
        argv_extra.append("--xlog")
    cmap = opts.get("cmap", "viridis")
    if cmap not in ("viridis", "magma", "inferno", "plasma", "jet", "turbo", "cividis", "gray"):
        raise BadRequest("cmap が不正です")
    argv_extra += ["--cmap", cmap]
    for k in ("vmin", "vmax"):
        if opts.get(k) not in (None, ""):
            v = inpgen._num(opts[k], k)
            argv_extra += [f"--{k}", repr(float(v))]
    dpi = int(inpgen._num(opts.get("dpi", 150), "dpi", 50, 600, integer=True))
    argv_extra += ["--dpi", str(dpi)]
    if opts.get("csv"):
        argv_extra.append("--csv")
    py = plot_python()
    if not python_has_mpl(py):
        raise BadRequest(f"matplotlib が使えません（{py}）")
    made, errs = [], []
    for f in want:
        unit = next((x.get("unit") for x in meta.get("files", []) if x["file"] == f), "")
        r = subprocess.run([py, str(PLOT_SCRIPT), "tally", "--input", str(d / f),
                            "--output-dir", str(d / "plots"), "--zlabel", unit or "",
                            *argv_extra], capture_output=True, text=True, timeout=600)
        if r.returncode == 0 and r.stdout.strip():
            made += json.loads(r.stdout.strip().splitlines()[-1])["files"]
        else:
            errs.append(f"{f}: {r.stderr[-800:]}")
    return {"ok": not errs, "files": made, "errors": errs}


def compare_plot(names, file, opts):
    if not isinstance(names, list) or not (2 <= len(names) <= 12):
        raise BadRequest("比較する実行を 2〜12 個選んでください")
    if not isinstance(file, str) or not FILE_RE.match(file) or not file.endswith(".out"):
        raise BadRequest("タリーファイル名が不正です")
    inputs = []
    for n in names:
        p = run_dir(n) / file
        if not p.is_file():
            raise BadRequest(f"{n} に {file} がありません")
        inputs.append(p)
    tag = time.strftime("%Y%m%d-%H%M%S")
    out = COMPARE / tag
    argv = [plot_python(), str(PLOT_SCRIPT), "compare"]
    labels = opts.get("labels") if isinstance(opts.get("labels"), list) else names
    for p, lab in zip(inputs, labels):
        argv += ["--input", str(p), "--label", str(lab)[:40]]
    argv += ["--output-dir", str(out)]
    if opts.get("xlog"):
        argv.append("--xlog")
    if opts.get("scale") == "linear":
        argv.append("--linear")
    r = subprocess.run(argv, capture_output=True, text=True, timeout=600)
    if r.returncode != 0:
        raise BadRequest(f"比較図の作成に失敗しました: {r.stderr[-800:]}")
    return {"ok": True, "tag": tag, "files": json.loads(r.stdout.strip().splitlines()[-1])["files"]}


# ---------------------------------------------------------------- ジオメトリ確認

def geom_check(project, mode, opts):
    """icntl=7（T-Gshow）/ 11（T-3Dshow）で短時間だけ PHITS を走らせて図を返す。"""
    if mode not in ("gshow", "3dshow"):
        raise BadRequest("mode は gshow か 3dshow です")
    exe = phits_exe(0)
    if not exe:
        raise BadRequest("PHITS の実行ファイルが見つかりません")
    p = dict(project)
    p["geom_check"] = opts or {}
    text, meta = inpgen.generate(p, mode=mode)
    GEOM.mkdir(parents=True, exist_ok=True)
    # 古いものを掃除（最新 20 件だけ残す）
    olds = sorted([x for x in GEOM.iterdir() if x.is_dir()], key=lambda x: x.stat().st_mtime)
    for x in olds[:-20]:
        shutil.rmtree(x, ignore_errors=True)
    tag = time.strftime("%Y%m%d-%H%M%S") + f"-{int(time.time() * 1000) % 1000:03d}"
    d = GEOM / tag
    d.mkdir()
    (d / "phits.inp").write_text(text, encoding="ascii", newline="\n")
    (d / "phits.in").write_text("file=phits.inp\n", encoding="ascii")
    with open(d / "phits.in", "rb") as stdin, open(d / "run.log", "wb") as log:
        try:
            r = subprocess.run([str(exe)], cwd=d, stdin=stdin, stdout=log, stderr=subprocess.STDOUT,
                               env=platform_.phits_env(CFG["phits_path"], 0), timeout=180)
            rc = r.returncode
        except subprocess.TimeoutExpired:
            raise BadRequest("ジオメトリ確認が 180 秒で終わりませんでした")
    logtxt = (d / "run.log").read_text(encoding="utf-8", errors="replace")
    errs = [l for l in logtxt.splitlines() if ERROR_RE.search(l)]
    conv = eps_to_png(sorted(d.glob("*.eps")), dpi=int(opts.get("dpi", 110)) if opts else 110)
    pngs = [f["png"] for f in conv.get("files", []) if f.get("ok")]
    return {"ok": rc == 0 and not errs and bool(pngs), "tag": tag, "png": pngs,
            "errors": errs[:10], "log_tail": logtxt[-3000:], "input": text,
            "warnings": meta["warnings"]}


# ---------------------------------------------------------------- 履歴

def read_progress(d, job):
    p = d / "run.log"
    try:
        size = p.stat().st_size
        with open(p, "rb") as f:
            f.seek(max(0, size - 65536))
            tail = f.read()
    except OSError:
        return None
    m = None
    for m in BATCH_RE.finditer(tail):
        pass
    total = job.get("maxbch") or 0
    return {"current": int(m.group(1)) if m else 0, "total": total,
            "histories": float(m.group(2)) if m else 0}


def run_info(name, full=False):
    d = RUNS / name
    broken = []
    try:
        job = read_record(d / "job.json", {})
        status = job.get("status", "unknown")
    except BrokenRecord:
        job, status = {}, "broken"
        broken.append("job.json")
    except OSError:
        job, status = {}, "unknown"
    if status in ("running",) and name not in RUNNING and not platform_.pid_alive(job.get("pid")):
        status = "done" if (d / "phits.out").exists() and "Program is finished" in \
            (d / "run.log").read_text(encoding="utf-8", errors="replace") else "failed"
    if status == "queued" and name not in QUEUE:
        status = "failed"
    meta = read_json(d / "meta.json", {}) or {}
    info = {
        "name": name, "status": status, "title": job.get("title"),
        "queued": job.get("queued"), "started": job.get("started"),
        "finished": job.get("finished"), "exit_code": job.get("exit_code"),
        "error": job.get("error"), "warnings": job.get("warnings", []),
        "notes": job.get("notes", ""), "tags": job.get("tags", []),
        "sweep": job.get("sweep"), "summary": job.get("summary"), "raw": bool(job.get("raw")),
        "maxbch": job.get("maxbch"), "maxcas": job.get("maxcas"),
        "progress": read_progress(d, job) if status == "running" else None,
        "png": sorted(p.name for p in d.glob("*.png")),
        "tally_files": meta.get("files", []),
        "broken": broken,
    }
    if full:
        info["plots"] = sorted(p.name for p in (d / "plots").glob("*")) if (d / "plots").is_dir() else []
        info["project"] = read_json(d / "project.json")
        broken += [f for f in ("project.json", "meta.json") if is_broken(d / f)]
        info["size_bytes"] = dir_size(d)
        info["omp_threads"] = job.get("omp_threads")
        info["exe"] = job.get("exe")
        info["post"] = job.get("post")
    return info


def list_runs():
    items = []
    if RUNS.exists():
        for d in RUNS.iterdir():
            if d.is_dir() and not d.name.startswith(".") and (d / "job.json").exists():
                items.append(run_info(d.name))
    items.sort(key=lambda r: r.get("queued") or "", reverse=True)
    return items


def read_log(name, offset, max_bytes=512 * 1024):
    d = run_dir(name)
    p = d / "run.log"
    job = read_json(d / "job.json", {}) or {}
    status = run_info(name)["status"] if (d / "job.json").exists() else "unknown"
    if not p.exists():
        return {"offset": 0, "size": 0, "data": "", "status": status}
    size = p.stat().st_size
    offset = max(0, min(int(offset), size))
    with open(p, "rb") as f:
        f.seek(offset)
        chunk = f.read(max_bytes)
    return {"offset": offset + len(chunk), "size": size, "status": status,
            "data": chunk.decode("utf-8", errors="replace"),
            "progress": read_progress(d, job)}


def tally_json(name, fn):
    d = run_dir(name)
    p = safe_file(d, fn)
    if p.suffix != ".out":
        raise BadRequest("タリー出力（.out）を指定してください")
    cache = d / ".cache" / (p.name + ".json")
    if cache.exists() and cache.stat().st_mtime >= p.stat().st_mtime:
        return cache.read_bytes()
    data = outparse.parse_file(p)
    err = p.with_name(p.stem + "_err.out")
    if err.exists():
        e = outparse.parse_file(err)
        for b, eb in zip(data["blocks"], e["blocks"]):
            if b["kind"] == "2d" and eb["kind"] == "2d":
                b["err"] = eb["z"]
    raw = json.dumps(data, separators=(",", ":")).encode("utf-8")
    cache.parent.mkdir(exist_ok=True)
    cache.write_bytes(raw)
    return raw


def cancel_run(name):
    d = run_dir(name)
    with LOCK:
        proc = RUNNING.get(name)
        try:
            job = read_record(d / "job.json", None)
        except BrokenRecord:
            if not proc:
                raise
            platform_.kill_tree(proc.pid)      # 記録には書けないが、計算は止める
            return {"ok": True}
        if job is None:
            raise FileNotFoundError(name)
        if name in QUEUE:
            QUEUE.remove(name)
            _write_job(d, status="cancelled", finished=now_iso())
            return {"ok": True, "was": "queued"}
        pid = proc.pid if proc else job.get("pid")
        if job.get("status") != "running" or not platform_.pid_alive(pid):
            raise BadRequest("実行中ではありません")
        _write_job(d, status="cancelled", cancel_requested=now_iso())
    platform_.kill_tree(pid)
    return {"ok": True}


def delete_run(name):
    d = run_dir(name)
    with LOCK:
        if name in RUNNING or name in QUEUE:
            raise BadRequest("実行中（または順番待ち）です。先に中止してください")
        if not d.exists():
            raise FileNotFoundError(name)
        if RUNS.resolve() not in d.resolve().parents:
            raise BadRequest("想定外のパスです")
        freed = dir_size(d)
        shutil.rmtree(d)
    return {"ok": True, "freed_bytes": freed}


def set_notes(name, notes, tags):
    d = run_dir(name)
    if not d.exists():
        raise FileNotFoundError(name)
    if notes is not None and (not isinstance(notes, str) or len(notes) > 4000):
        raise BadRequest("メモは 4000 文字までの文字列にしてください")
    if tags is not None:
        if not isinstance(tags, list) or any(not isinstance(t, str) for t in tags):
            raise BadRequest("タグは文字列の配列で送ってください")
        tags = [t.strip()[:32] for t in tags if t.strip()][:12]
    with LOCK:
        kw = {"notes_updated": now_iso()}
        if notes is not None:
            kw["notes"] = notes
        if tags is not None:
            kw["tags"] = tags
        job = _write_job(d, **kw)
    return {"ok": True, "notes": job.get("notes", ""), "tags": job.get("tags", [])}


def make_zip(name):
    d = run_dir(name)
    if not d.exists():
        raise FileNotFoundError(name)
    import tempfile
    fd, tmp = tempfile.mkstemp(prefix=f"phits_{name}_", suffix=".zip")
    os.close(fd)
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as zf:
        for p in d.rglob("*"):
            if p.is_file() and ".cache" not in p.parts:
                zf.write(p, f"{name}/{p.relative_to(d).as_posix()}")
    return tmp


# ---------------------------------------------------------------- スイープ

def _get_path(obj, path):
    cur = obj
    for key in path:
        if isinstance(cur, list):
            cur = cur[int(key)]
        else:
            cur = cur[key]
    return cur


def _set_path(obj, path, value):
    cur = obj
    for key in path[:-1]:
        cur = cur[int(key)] if isinstance(cur, list) else cur[key]
    last = path[-1]
    if isinstance(cur, list):
        cur[int(last)] = value
    else:
        cur[last] = value


def start_sweep(base, project, param, values, label=None):
    """project の 1 か所（param = "sources.0.energy.e0" など）を values で振って N 本積む。"""
    check_name(base)
    if not isinstance(param, str) or not re.match(r"^[A-Za-z0-9_.]{1,80}$", param):
        raise BadRequest("振るパラメータの指定が不正です")
    if not isinstance(values, list) or not (1 <= len(values) <= 50):
        raise BadRequest("値は 1〜50 個にしてください")
    path = param.split(".")
    try:
        _get_path(project, path)
    except (KeyError, IndexError, ValueError, TypeError):
        raise BadRequest(f"project に {param} がありません")
    import copy
    projects = []
    for v in values:
        p = copy.deepcopy(project)
        _set_path(p, path, v)
        inpgen.validate(p)       # 全部通ってから投入する
        projects.append(p)
    group = unique_name(base)
    width = max(2, len(str(len(values))))
    names = []
    for i, (p, v) in enumerate(zip(projects, values)):
        n = unique_name(f"{group}_{i + 1:0{width}d}")
        start_run(n, p, extra={"sweep": {"group": group, "param": param, "label": label or param,
                                          "value": v, "index": i}})
        names.append(n)
    return {"ok": True, "group": group, "names": names}


# ---------------------------------------------------------------- プリセット

def load_presets():
    items = []
    for p in sorted((ROOT / "presets").glob("*.json")):
        d = read_json(p)
        if isinstance(d, dict) and d.get("project"):
            items.append({"id": p.stem, "label": d.get("label", p.stem), "note": d.get("note", ""),
                          "builtin": True, "project": d["project"]})
    user = read_json(STATE / "presets.json", []) or []
    for u in user:
        u["builtin"] = False
        items.append(u)
    return items


def save_user_preset(label, note, project):
    label = str(label or "").strip()[:60]
    if not label:
        raise BadRequest("プリセットには名前が要ります")
    inpgen.validate(project)
    user = read_record(STATE / "presets.json", [], list)
    user = [u for u in user if u.get("label") != label]
    user.append({"id": f"user-{int(time.time())}", "label": label,
                 "note": str(note or "")[:120], "project": project})
    if len(user) > 50:
        raise BadRequest("ユーザープリセットは 50 個までです")
    write_json(STATE / "presets.json", user)
    return {"ok": True}


def delete_user_preset(pid):
    user = read_record(STATE / "presets.json", [], list)
    user = [u for u in user if u.get("id") != pid]
    write_json(STATE / "presets.json", user)
    return {"ok": True}
