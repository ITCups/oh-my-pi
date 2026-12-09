#!/usr/bin/env python3
"""Package and publish built oh-my-pi fork binaries to Project Hub's Release Store.

Naming convention:
  - Linux:   oh-my-pi-<X.Y.Z>-linux-x64.tar.gz
  - Windows: oh-my-pi-<X.Y.Z>-win32-x64.zip

Pre-flight guards:
  - Aborts if Git upstream is ahead of local HEAD
  - Aborts if Project Hub already has >= local version for the target platform key
  - Requires Project Hub publication without pruning existing releases
  - Streams artifact with SHA-256 and --git-commit <HEAD> provenance
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile
from pathlib import Path
from typing import Any

PROJECT_SLUG = "oh-my-pi"
SEMVER_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)$")


def parse_version(raw: str) -> tuple[int, int, int]:
    m = SEMVER_RE.fullmatch(raw.strip())
    if not m:
        raise ValueError(f"Invalid SemVer version: {raw!r} (expected X.Y.Z)")
    return int(m.group(1)), int(m.group(2)), int(m.group(3))


def detect_version(repo_root: Path) -> str:
    pkg = json.loads((repo_root / "package.json").read_text(encoding="utf-8"))
    catalog = (pkg.get("workspaces") or {}).get("catalog") or {}
    ver = catalog.get("@oh-my-pi/pi-coding-agent") or pkg.get("version") or ""
    parse_version(ver)
    return ver


def default_platform_key() -> str:
    return "win32_x64" if os.name == "nt" or platform.system().lower() == "windows" else "linux_x64"


def find_phub() -> str:
    found = shutil.which("phub")
    if found:
        return found
    local = Path.home() / ".local" / "bin" / ("phub.exe" if os.name == "nt" else "phub")
    return str(local) if local.is_file() else "phub"


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def check_git_upstream(repo_root: Path, *, fetch: bool = True) -> tuple[str, int]:
    head = subprocess.check_output(
        ["git", "-C", str(repo_root), "rev-parse", "HEAD"], text=True
    ).strip()
    if fetch:
        subprocess.run(
            ["git", "-C", str(repo_root), "fetch", "--quiet"],
            capture_output=True,
            text=True,
            check=False,
        )
    r = subprocess.run(
        ["git", "-C", str(repo_root), "rev-list", "--count", "HEAD..@{u}"],
        capture_output=True,
        text=True,
        check=False,
    )
    behind = int((r.stdout or "0").strip() or "0") if r.returncode == 0 else 0
    return head, behind


def fetch_server_manifest(phub_bin: str) -> dict[str, Any] | None:
    r = subprocess.run(
        [phub_bin, "release", "info", PROJECT_SLUG, "--json"],
        capture_output=True,
        text=True,
        check=False,
    )
    if r.returncode != 0:
        if "404" in (r.stderr or ""):
            return None
        raise RuntimeError(f"phub release info failed: {(r.stderr or r.stdout).strip()}")
    return json.loads(r.stdout)


def package_artifact(source: Path, version: str, plat_key: str, out_dir: Path) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    if plat_key == "linux_x64":
        out_path = out_dir / f"{PROJECT_SLUG}-{version}-linux-x64.tar.gz"
        if source.is_file() and source.name.endswith(".tar.gz"):
            shutil.copy2(source, out_path)
            return out_path
        with tarfile.open(out_path, "w:gz", compresslevel=9) as tf:
            if source.is_file():
                tf.add(source, arcname=source.name)
            else:
                for p in sorted(source.rglob("*")):
                    if p.is_file():
                        tf.add(p, arcname=p.relative_to(source).as_posix())
        return out_path

    if plat_key == "win32_x64":
        out_path = out_dir / f"{PROJECT_SLUG}-{version}-win32-x64.zip"
        if source.is_file() and source.name.endswith(".zip"):
            shutil.copy2(source, out_path)
            return out_path
        with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            if source.is_file():
                zf.write(source, arcname=source.name)
            else:
                for p in sorted(source.rglob("*")):
                    if p.is_file():
                        zf.write(p, arcname=p.relative_to(source).as_posix())
        return out_path

    raise ValueError(f"Unsupported platform key: {plat_key}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Package and publish built oh-my-pi artifacts to Project Hub."
    )
    parser.add_argument("--repo-root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--artifact", type=Path, required=True, help="Built binary, directory, or archive")
    parser.add_argument("--version", default=None, help="Override X.Y.Z version (default: package.json)")
    parser.add_argument(
        "--platform",
        choices=("linux_x64", "win32_x64"),
        default=default_platform_key(),
        help="Target platform key",
    )
    parser.add_argument("--dry-run", action="store_true", help="Stage archive without uploading")
    parser.add_argument("--skip-git-fetch", action="store_true", help="Skip git fetch in offline runs")
    parser.add_argument("--verify-only", action="store_true", help="Allow identical-version verification")
    parser.add_argument("--notes-url", default=None, help="Optional https:// release notes URL")
    args = parser.parse_args(argv)

    repo_root = args.repo_root.resolve()
    version = args.version or detect_version(repo_root)
    parse_version(version)

    if not args.artifact.exists():
        print(f"ERROR: artifact path does not exist: {args.artifact}", file=sys.stderr)
        return 2

    head_sha, behind = check_git_upstream(repo_root, fetch=not args.skip_git_fetch)
    if behind > 0 and not args.dry_run:
        print(
            f"ERROR: local branch is behind upstream by {behind} commit(s); pull/rebase first.",
            file=sys.stderr,
        )
        return 1

    phub_bin = find_phub()
    if not args.dry_run:
        manifest = fetch_server_manifest(phub_bin)
        current = ((manifest or {}).get("files") or {}).get(args.platform)
        if current and current.get("version"):
            srv_v = parse_version(current["version"])
            loc_v = parse_version(version)
            if srv_v > loc_v:
                print(
                    f"ERROR: server {args.platform} version {current['version']} is newer than {version}.",
                    file=sys.stderr,
                )
                return 1
            if srv_v == loc_v and not args.verify_only:
                print(
                    f"ERROR: {PROJECT_SLUG} {version} ({args.platform}) is already published. "
                    "Bump version or pass --verify-only.",
                    file=sys.stderr,
                )
                return 1
        try:
            help_result = subprocess.run(
                [phub_bin, "release", "publish", "--help"],
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                capture_output=True,
                text=True,
                check=False,
            )
        except OSError:
            help_result = None
        if (
            help_result is None
            or help_result.returncode != 0
            or not re.search(r"(?<![\w-])--no-prune(?![\w-])", help_result.stdout)
        ):
            print(
                "ERROR: installed phub does not advertise release publish --no-prune; "
                "update phub before publishing.",
                file=sys.stderr,
            )
            return 1

    with tempfile.TemporaryDirectory(prefix="omp-release-") as tmp:
        staged = package_artifact(args.artifact.resolve(), version, args.platform, Path(tmp))
        digest = sha256_file(staged)
        print(f"Staged {staged.name} ({staged.stat().st_size // 1024} KB) sha256:{digest} commit={head_sha[:12]}")
        if args.dry_run:
            print("Dry run complete; nothing uploaded.")
            return 0
        cmd = [phub_bin, "release", "publish", PROJECT_SLUG, "--no-prune", str(staged), "--git-commit", head_sha]
        if args.notes_url:
            cmd.extend(["--notes-url", args.notes_url])
        return subprocess.run(
            cmd,
            check=False,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        ).returncode


if __name__ == "__main__":
    raise SystemExit(main())
