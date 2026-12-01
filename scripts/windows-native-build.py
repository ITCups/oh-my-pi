"""Build the Windows addon on an unselected desktop; never switch the input desktop.

Usage: python scripts/windows-native-build.py --log PATH [--bun PATH]
The private desktop contains consoles from Cargo/compiler descendants as well as
first-party helpers. This is UI isolation, not a filesystem or security sandbox.
"""
import argparse
import ctypes
from ctypes import wintypes as W
import msvcrt
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tomllib
import uuid


class Startup(ctypes.Structure):
    _fields_ = [("cb", W.DWORD), ("reserved", W.LPWSTR), ("desktop", W.LPWSTR),
                ("title", W.LPWSTR)] + [(n, W.DWORD) for n in
                ("x", "y", "width", "height", "cols", "rows", "fill", "flags")] + [
                ("show", W.WORD), ("reserved_size", W.WORD), ("reserved_bytes", ctypes.c_void_p),
                ("stdin", W.HANDLE), ("stdout", W.HANDLE), ("stderr", W.HANDLE)]


class Process(ctypes.Structure):
    _fields_ = [("process", W.HANDLE), ("thread", W.HANDLE),
                ("pid", W.DWORD), ("tid", W.DWORD)]


class BasicLimits(ctypes.Structure):
    _fields_ = [("process_time", ctypes.c_int64), ("job_time", ctypes.c_int64),
                ("flags", W.DWORD), ("min_working_set", ctypes.c_size_t),
                ("max_working_set", ctypes.c_size_t), ("active_limit", W.DWORD),
                ("affinity", ctypes.c_size_t), ("priority", W.DWORD), ("scheduling", W.DWORD)]


class Limits(ctypes.Structure):
    _fields_ = [("basic", BasicLimits), ("io", ctypes.c_uint64 * 6),
                ("process_memory", ctypes.c_size_t), ("job_memory", ctypes.c_size_t),
                ("peak_process", ctypes.c_size_t), ("peak_job", ctypes.c_size_t)]


def run_isolated(argv, cwd, log_path):
    """Run an audited noninteractive build tree, retaining its exact output/exit."""
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    user = ctypes.WinDLL("user32", use_last_error=True)
    user.CreateDesktopW.argtypes = [W.LPCWSTR, W.LPCWSTR, ctypes.c_void_p, W.DWORD, W.DWORD, ctypes.c_void_p]
    user.CreateDesktopW.restype = W.HANDLE
    user.CloseDesktop.argtypes = [W.HANDLE]
    kernel.CreateJobObjectW.argtypes = [ctypes.c_void_p, W.LPCWSTR]
    kernel.CreateJobObjectW.restype = W.HANDLE
    kernel.SetInformationJobObject.argtypes = [W.HANDLE, ctypes.c_int, ctypes.c_void_p, W.DWORD]
    kernel.AssignProcessToJobObject.argtypes = [W.HANDLE, W.HANDLE]
    kernel.CreateProcessW.argtypes = [W.LPCWSTR, W.LPWSTR, ctypes.c_void_p, ctypes.c_void_p,
        W.BOOL, W.DWORD, ctypes.c_void_p, W.LPCWSTR, ctypes.POINTER(Startup), ctypes.POINTER(Process)]
    kernel.ResumeThread.argtypes = [W.HANDLE]
    kernel.ResumeThread.restype = W.DWORD
    kernel.WaitForSingleObject.argtypes = [W.HANDLE, W.DWORD]
    kernel.GetExitCodeProcess.argtypes = [W.HANDLE, ctypes.POINTER(W.DWORD)]
    kernel.TerminateProcess.argtypes = [W.HANDLE, W.UINT]
    kernel.CloseHandle.argtypes = [W.HANDLE]
    name = "omp-native-build-" + uuid.uuid4().hex
    desktop = user.CreateDesktopW(name, None, None, 0, 0x01FF, None)
    if not desktop:
        raise ctypes.WinError(ctypes.get_last_error())
    job = None
    process = Process()
    resumed = False
    try:
        job = kernel.CreateJobObjectW(None, None)
        if not job:
            raise ctypes.WinError(ctypes.get_last_error())
        limits = Limits()
        limits.basic.flags = 0x2000  # Kill only this build's descendants on abnormal runner exit.
        if not kernel.SetInformationJobObject(job, 9, ctypes.byref(limits), ctypes.sizeof(limits)):
            raise ctypes.WinError(ctypes.get_last_error())
        with open(os.devnull, "rb") as incoming, open(log_path, "wb") as output:
            handles = [msvcrt.get_osfhandle(incoming.fileno()), msvcrt.get_osfhandle(output.fileno())]
            for handle in handles:
                os.set_handle_inheritable(handle, True)
            startup = Startup()
            startup.cb = ctypes.sizeof(startup)
            startup.desktop = name
            startup.flags = 0x101 | 0x80  # Standard handles, SW_HIDE, no busy cursor.
            startup.show = 0
            startup.stdin, startup.stdout, startup.stderr = handles[0], handles[1], handles[1]
            command = ctypes.create_unicode_buffer(subprocess.list2cmdline(argv))
            flags = 0x08000000 | 0x00000004  # No console; suspended until owned by the job.
            try:
                if not kernel.CreateProcessW(argv[0], command, None, None, True, flags,
                                             None, str(cwd), ctypes.byref(startup), ctypes.byref(process)):
                    raise ctypes.WinError(ctypes.get_last_error())
            finally:
                for handle in handles:
                    os.set_handle_inheritable(handle, False)
            if not kernel.AssignProcessToJobObject(job, process.process):
                raise ctypes.WinError(ctypes.get_last_error())
            print("BUILD_DESKTOP:", name, "PID:", process.pid, flush=True)
            if kernel.ResumeThread(process.thread) == 0xFFFFFFFF:
                raise ctypes.WinError(ctypes.get_last_error())
            resumed = True
            while True:
                status = kernel.WaitForSingleObject(process.process, 1000)
                if status == 0:
                    break
                if status != 258:
                    raise ctypes.WinError(ctypes.get_last_error())
            code = W.DWORD()
            if not kernel.GetExitCodeProcess(process.process, ctypes.byref(code)):
                raise ctypes.WinError(ctypes.get_last_error())
            print("BUILD_EXIT:", code.value, "LOG:", log_path, flush=True)
            return code.value
    finally:
        if process.process and not resumed:
            kernel.TerminateProcess(process.process, 125)
        for handle in (process.thread, process.process, job):
            if handle:
                kernel.CloseHandle(handle)
        user.CloseDesktop(desktop)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--log", type=Path, required=True)
    parser.add_argument("--bun", default=shutil.which("bun"))
    args = parser.parse_args()
    if sys.platform != "win32":
        parser.error("Windows only")
    if not args.bun or not Path(args.bun).is_file():
        parser.error("existing Bun executable required")
    args.log.parent.mkdir(parents=True, exist_ok=True)
    root = Path(__file__).resolve().parent.parent
    rustup = shutil.which("rustup")
    if not rustup or not (Path(rustup).parent / "cargo.exe").is_file():
        parser.error("native rustup and its cargo.exe proxy required")
    # Do not silently use MSYS's older, non-rustup Cargo ahead of the pinned toolchain.
    os.environ["PATH"] = str(Path(rustup).parent) + os.pathsep + os.environ.get("PATH", "")
    toolchain = tomllib.loads((root / "rust-toolchain.toml").read_text())["toolchain"]["channel"]
    os.environ["RUSTUP_TOOLCHAIN"] = toolchain
    return run_isolated([str(Path(args.bun).resolve()), str(root / "scripts/bazel-natives.ts"), "host"],
                        root, args.log.resolve())


if __name__ == "__main__":
    raise SystemExit(main())
