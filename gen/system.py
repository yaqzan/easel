"""What Windows has to be asked: memory, whether a process is still the same one, starting and ending the engine."""
import ctypes
import os
import subprocess
import sys
from ctypes import wintypes
from pathlib import Path

NO_WINDOW = 0x08000000
_k32 = ctypes.WinDLL('kernel32', use_last_error=True)
_k32.OpenProcess.restype = wintypes.HANDLE


class _Memory(ctypes.Structure):
    _fields_ = [('size', wintypes.DWORD), ('load', wintypes.DWORD)] + [
        (n, ctypes.c_ulonglong) for n in ('ram', 'ram_free', 'commit_limit', 'commit_free', 'virtual', 'virtual_free', 'extended')]


def commit() -> tuple[int, int]:
    """Memory promised to programs, and the most Windows can promise, in bytes. At the limit the whole PC hangs."""
    m = _Memory(size=ctypes.sizeof(_Memory))
    if not _k32.GlobalMemoryStatusEx(ctypes.byref(m)):
        raise ctypes.WinError(ctypes.get_last_error())
    return m.commit_limit - m.commit_free, m.commit_limit


def born(pid: int) -> int | None:
    """When a running process started, or None. Windows reuses process numbers, so a number alone proves nothing."""
    handle = _k32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not handle:
        return None
    handle = wintypes.HANDLE(handle)
    try:
        code, times = wintypes.DWORD(), [ctypes.c_ulonglong() for _ in range(4)]
        ok = _k32.GetExitCodeProcess(handle, ctypes.byref(code)) and _k32.GetProcessTimes(handle, *map(ctypes.byref, times))
        return times[0].value if ok and code.value == 259 else None  # STILL_ACTIVE
    finally:
        _k32.CloseHandle(handle)


# A middleman that exits at once, so the engine is nobody's child: ending or restarting this server leaves a fill running.
_LAUNCH = ('import subprocess,sys;f=open(sys.argv[1],"wb");print(subprocess.Popen(sys.argv[3:],cwd=sys.argv[2],'
           'stdin=subprocess.DEVNULL,stdout=f,stderr=f,creationflags=0x08000200).pid)')


def launch(command: list[str], folder: Path, log: Path) -> int:
    done = subprocess.run([sys.executable, '-I', '-S', '-c', _LAUNCH, str(log), str(folder), *command],
                          capture_output=True, text=True, timeout=120, creationflags=NO_WINDOW)
    if done.returncode:
        raise OSError(done.stderr.strip()[-300:])
    return int(done.stdout)


def running_from(folder: Path) -> bool:
    """Is someone's copy of the engine there, even if it doesn't answer yet? Slow, so only asked when about to start one.
    Raises TimeoutExpired when Windows is too busy to say."""
    out = subprocess.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command',
                          "Get-CimInstance Win32_Process -Filter \"name like 'python%'\" | ForEach-Object { $_.CommandLine }"],
                         capture_output=True, text=True, errors='replace', timeout=90, creationflags=NO_WINDOW, check=True).stdout
    home = os.path.normcase(folder)
    return any('main.py' in line and home in os.path.normcase(line) for line in out.splitlines())


def end(pid: int) -> None:
    """The engine is two processes, a launcher and the worker that holds the memory: end the whole tree."""
    subprocess.run(['taskkill.exe', '/PID', str(pid), '/T', '/F'], capture_output=True, timeout=60, creationflags=NO_WINDOW)
