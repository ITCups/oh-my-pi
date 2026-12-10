# Investigation: Windows release daemon smoke fails with a stale native addon

- **Started:** 2026-12-09
- **Affected target:** Windows x64 OMP 19.5.0 release candidate only; nothing uploaded at discovery.
- **Scope:** Diagnose and build using disposable release worktree artifacts; do not install or activate profiles.

## Findings

The first 19.5.0 standalone Windows executable reported the expected version and exact-route capability, but `--smoke-test` failed during local daemon startup with `undefined is not an object (...listen)`. The installed Hub 19.4.10 executable passed the same isolated smoke check. No relevant daemon, native IPC source, or bundler code changed from the prior Windows release revision.

An export probe found `IpcServer.listen` in both addon candidates, but `TouchBroker.listen` was missing from the addon copied from the main checkout. A version stamp establishes version metadata, not build freshness or export compatibility. The addon from the known 19.4.10 Windows build input has both listener exports. The daemon starts both listeners in `packages/coding-agent/src/daemon/server.ts`.

## Correction and acceptance

Copy the known-good addon into the isolated release worktree, check both listener exports, and use `scripts/stamp-native-version.ts` on the copy. Rebuild only Windows x64 with `scripts/ci-release-build-binaries.ts --targets win32-x64`. Require the actual standalone release candidate to pass `--smoke-test` before upload. Leave the prior installed runtime, other worktrees, and Linux artifact untouched.

The corrected Windows x64 build completed and reported `omp/19.5.0`, `task-operator-cross-provider-route-v1`, and `smoke-test: ok`. The failed candidate was never uploaded.

## Recurrence 2026-12-10 — Windows 19.5.2

The isolated release worktree is at `9d720c6754bdfaee509e2ef3360d9274273502b3`. The addon copied from the main checkout again lacks `TouchBroker`; the first compiled candidate reports `omp/19.5.2` but fails `--smoke-test` at `TouchBroker2.listen`. Nothing was uploaded.

The addon in `.worktrees/omp-19-4-9-win-build-2/packages/natives/native/` exports both `TouchBroker.listen` and `IpcServer.listen`. Its worktree revision is `9a42879286efc101d4ac0bbe4e4ec87933237855`; comparing `crates/natives` and `crates/builtins` against the release revision shows no differences. Copy this compatible addon into the isolated release worktree, stamp the copy, rebuild, and require clean-PATH standalone version and smoke checks before publishing.

The corrected `packages/coding-agent/dist/omp.exe` passes `--version` (`omp/19.5.2`) and `--smoke-test` (`smoke-test: ok`) with `PATH=C:/Windows/System32`. A focused PE import audit of the executable and addon finds only Windows system/API-set dependencies. Executable SHA256: `ec3c8aefd2eafba402757e3ea6e0435d02535a6f426ef8144ce92f18988f321b`.

Published through `scripts/publish_hub_release.py --artifact packages/coding-agent/dist/omp.exe`, which uses `--no-prune`. `phub release info oh-my-pi --json` confirms Windows 19.5.2, commit `9d720c6754bdfaee509e2ef3360d9274273502b3`, archive size 161165335 bytes, and archive SHA256 `22c92f5c088fc52ce831bab280986a487d43e921e08b38b5410c824dcf457121`. Linux 19.5.2 retains its original hash, and all six pre-publication version entries remain.

Live change: only the Windows latest artifact advances from 19.5.1 to 19.5.2. Recovery remains the retained `/downloads/oh-my-pi/oh-my-pi-19.5.1-win32-x64.zip`; no deletion or monotonic-version bypass is permitted. A corrected latest would require a separately authorized higher-version release. No installed runtime was replaced; the main-checkout addon remains untouched. Downloaded-artifact execution was not separately checked.
