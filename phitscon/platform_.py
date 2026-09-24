"""
Windows / Linux（/ macOS）の差分をここに閉じ込める。

他のモジュールは OS を意識せず、ここの関数だけを使う。
PHITS の実行ファイル名は配布物の bin/ に合わせている:
  Windows: phits_win.exe / phits_openmp_win.exe
  Linux  : phits_lin     / phits_omp_lin
  macOS  : phits_mac     / phits_omp_mac
"""

import glob
import os
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

IS_WIN = sys.platform.startswith("win")
IS_MAC = sys.platform == "darwin"

if IS_WIN:
    EXE_SINGLE, EXE_OMP = "phits_win.exe", "phits_openmp_win.exe"
    ANGEL_EXE = "angel_win.exe"
elif IS_MAC:
    EXE_SINGLE, EXE_OMP = "phits_mac", "phits_omp_mac"
    ANGEL_EXE = "angel_mac"
else:
    EXE_SINGLE, EXE_OMP = "phits_lin", "phits_omp_lin"
    ANGEL_EXE = "angel_lin"


def os_label():
    return "windows" if IS_WIN else ("macos" if IS_MAC else "linux")


def find_phits_exe(phits_path, override=None, omp_threads=0):
    """使う実行ファイルを返す。見つからなければ None。"""
    if override:
        p = Path(override).expanduser()
        if not p.is_absolute():
            p = Path(phits_path) / "bin" / p
        return p if p.is_file() else None
    bindir = Path(phits_path) / "bin"
    names = [EXE_OMP, EXE_SINGLE] if omp_threads > 0 else [EXE_SINGLE, EXE_OMP]
    for n in names:
        if (bindir / n).is_file():
            return bindir / n
    # 自前ビルド（phits_LinIfort など）も拾う
    pats = ["phits*_win*.exe"] if IS_WIN else ["phits_Lin*", "phits_*lin*"]
    for pat in pats:
        for c in sorted(glob.glob(str(bindir / pat))):
            if "dbg" not in c and "mpi" not in c:
                return Path(c)
    return None


def find_ghostscript(override=None):
    if override:
        p = Path(override).expanduser()
        return p if p.is_file() else (shutil.which(override) and Path(shutil.which(override)))
    names = ["gswin64c", "gswin32c", "gs"] if IS_WIN else ["gs"]
    for n in names:
        w = shutil.which(n)
        if w:
            return Path(w)
    if IS_WIN:
        for base in (os.environ.get("ProgramFiles", r"C:\Program Files"),
                     os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")):
            hits = sorted(glob.glob(os.path.join(base, "gs", "gs*", "bin", "gswin*c.exe")))
            if hits:
                return Path(hits[-1])
    return None


def popen_kwargs():
    """子プロセスをプロセスグループごと止められるように起動する。"""
    if IS_WIN:
        flags = subprocess.CREATE_NEW_PROCESS_GROUP | getattr(subprocess, "CREATE_NO_WINDOW", 0)
        return {"creationflags": flags}
    return {"start_new_session": True}


def pid_alive(pid):
    try:
        pid = int(pid)
    except (TypeError, ValueError):
        return False
    if pid <= 0:
        return False
    if IS_WIN:
        import ctypes
        from ctypes import wintypes
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        STILL_ACTIVE = 259
        k32 = ctypes.windll.kernel32
        h = k32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
        if not h:
            return False
        try:
            code = wintypes.DWORD()
            if not k32.GetExitCodeProcess(h, ctypes.byref(code)):
                return False
            return code.value == STILL_ACTIVE
        finally:
            k32.CloseHandle(h)
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def kill_tree(pid, grace=5.0):
    """プロセスとその子を止める。Windows は taskkill /T、他は killpg。"""
    pid = int(pid)
    if IS_WIN:
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(pid)],
                       capture_output=True, timeout=30)
        return
    try:
        os.killpg(pid, signal.SIGTERM)
    except ProcessLookupError:
        return
    deadline = time.time() + grace
    while time.time() < deadline and pid_alive(pid):
        time.sleep(0.2)
    if pid_alive(pid):
        try:
            os.killpg(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass


def phits_env(phits_path, omp_threads):
    env = dict(os.environ)
    env["PHITSPATH"] = str(phits_path)
    if omp_threads > 0:
        env["OMP_NUM_THREADS"] = str(omp_threads)
    if not IS_WIN:
        # 配布版 Linux バイナリが同梱の .so を探せるように
        bindir = str(Path(phits_path) / "bin")
        env["LD_LIBRARY_PATH"] = bindir + (":" + env["LD_LIBRARY_PATH"]
                                          if env.get("LD_LIBRARY_PATH") else "")
    return env
