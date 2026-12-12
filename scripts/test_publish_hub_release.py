"""Exercise native Release Store publication locally without an upload."""

import contextlib
import io
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import publish_hub_release as publisher


class NonPruningPublisherTests(unittest.TestCase):
    def run_release(self, capability, *args, current="19.4.10", behind=0):
        calls = []
        help_call = ["fixture-phub", "release", "publish", "--help"]

        def run(command, **kwargs):
            calls.append(command)
            if command == help_call:
                if isinstance(capability, OSError):
                    raise capability
                return subprocess.CompletedProcess(command, 0, capability, "")
            self.assertEqual(command[:4], ["fixture-phub", "release", "publish", "oh-my-pi"])
            self.assertTrue(any(Path(arg).is_file() for arg in command[4:]))
            return subprocess.CompletedProcess(command, 0)

        with tempfile.TemporaryDirectory() as directory:
            artifact = Path(directory) / "omp.exe"
            artifact.write_bytes(b"fixture binary")
            with (
                patch.object(publisher, "check_git_upstream", return_value=("a" * 40, behind)),
                patch.object(publisher, "find_phub", return_value="fixture-phub"),
                patch.object(publisher, "fetch_server_manifest", return_value={"files": {"win32_x64": {"version": current}}}),
                patch.object(publisher.subprocess, "run", side_effect=run),
                contextlib.redirect_stdout(io.StringIO()),
                contextlib.redirect_stderr(io.StringIO()) as errors,
            ):
                result = publisher.main(["--artifact", str(artifact), "--version", "19.5.0", "--platform", "win32_x64", *args])
        return result, calls, errors.getvalue()

    def test_upload_retains_existing_releases_and_commit_provenance(self):
        result, calls, _ = self.run_release("  --no-prune          preserve existing builds\n")
        self.assertEqual(result, 0)
        help_call, upload = calls
        self.assertEqual(help_call[-1], "--help")
        self.assertIn("--no-prune", upload)
        self.assertEqual(upload[upload.index("--git-commit") + 1], "a" * 40)
        self.assertTrue(any(arg.endswith("oh-my-pi-19.5.0-win32-x64.zip") for arg in upload))

    def test_missing_capability_refuses_without_upload(self):
        for capability in ("", "--no-prune-builds", FileNotFoundError("fixture missing")):
            with self.subTest(capability=capability):
                result, calls, error = self.run_release(capability)
                self.assertEqual(result, 1)
                self.assertEqual(len(calls), 1)
                self.assertIn("--no-prune", error)

    def test_dry_run_never_requires_the_capability_or_uploads(self):
        result, calls, _ = self.run_release("", "--dry-run")
        self.assertEqual((result, calls), (0, []))

    def test_existing_monotonic_and_upstream_guards_stop_the_upload(self):
        for options in ({"current": "19.5.0"}, {"current": "19.6.1"}, {"behind": 1}):
            with self.subTest(options=options):
                result, calls, _ = self.run_release("--no-prune", **options)
                self.assertEqual((result, calls), (1, []))

    def test_single_file_binary_archives_as_canonical_omp_name(self):
        import tarfile
        import zipfile

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            win_bin = root / "omp-windows-x64.exe"
            win_bin.write_bytes(b"win-binary")
            win_archive = publisher.package_artifact(win_bin, "19.5.4", "win32_x64", root / "out")
            with zipfile.ZipFile(win_archive) as zf:
                self.assertEqual(zf.namelist(), ["omp.exe"])

            lin_bin = root / "omp-linux-x64"
            lin_bin.write_bytes(b"linux-binary")
            lin_archive = publisher.package_artifact(lin_bin, "19.5.4", "linux_x64", root / "out")
            with tarfile.open(lin_archive, "r:gz") as tf:
                self.assertEqual(tf.getnames(), ["omp"])


if __name__ == "__main__":
    unittest.main()
