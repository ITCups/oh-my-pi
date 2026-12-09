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
