# Investigation: Antigravity dummy ACP driver times out

- **Started:** 2026-12-09 · **Last updated:** 2026-12-09
- **Status:** resolved
- **Symptom:** Offline dummy ACP production-transport case reaches trusted HTTPS probes and both dummy proxy requests, but its driver does not exit before the 10-second test deadline.
- **Affected targets:** Task-owned Windows fixture; no installed runtime changed.
- **Access:** Local disposable fixture and maintained source worktree; synthetic credentials only.
- **Invasiveness agreed:** Reversible local implementation and isolated tests before any real connection test.
- **Changes made on live systems:** None.

## Findings and evidence ledger

| Approach / assumption | Experiment and source | Observation / learning | Unmet acceptance / next gate |
|---|---|---|---|
| Explicit Bun fetch proxy overrides parent bypass | Initial offline scoped-proxy tests with `NO_PROXY=*` | No proxy request; the same fixture works when bypass is empty. Explicit Bun fetch proxy is insufficient. | Use explicit scoped Node HTTP(S) transport, never mutate parent environment. |
| Scoped Node transport and sanitized child provide routing | Implementer final `bun test packages/ai/test/antigravity-cli-proxy-integration.test.ts`, uncommitted task source | 8 pass, 1 fail; both TLS origins and dummy requests observed; first driver times out with empty stderr. | Distinguish protocol-response wait, owned-child exit wait, and event-loop resource leak. No live probes or shipment. |
| Fixture deadline keeps a successful driver alive | One phase-instrumented production case | Transport ready, initialized, closed, exited and written all observed; the test took 9.57 seconds. The uncancelled three-second `Bun.sleep` race remained live after initialization succeeded. | Replace with a cancellable deadline; retain original protocol and subprocess bounds. |
| Cancel the losing initialization deadline | Final focused integration file | 9 tests passed, 0 failed, 37 assertions in 17.25 seconds; TLS trust/refusal, CONNECT refusal, timeout/cancel, synthetic native login, credential redirect safety and real dummy ACP are covered. | Installed/live connectivity is a separate task gate. |

## Root cause and fix

The fixture's losing initialization deadline was never cancelled after a successful ACP handshake. This retained work narrowed the subprocess timeout margin on Windows; it was not evidence that the protocol or owned child failed to terminate. `packages/ai/test/fixtures/agy-proxy-driver.ts` now clears the deadline in `finally`. Temporary phase diagnostics were removed. The production proxy implementation does not need a lifetime workaround.

## Reproduction

Run the focused `packages/ai/test/antigravity-cli-proxy-integration.test.ts` from the task worktree with the existing Bun executable supplied through `BUN_COMPILE_EXECUTABLE_PATH`. Local proxy/origins never forward non-loopback connections.

## Rollout

The fix is verified on the affected task-owned Windows fixture. No installed or remote rollout occurred during diagnosis. The broader ACP setup still requires its separate installation and real-connectivity acceptance.
