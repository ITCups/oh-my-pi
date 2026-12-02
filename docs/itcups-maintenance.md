# ITCups native OMP maintenance

This fork is the authoritative native source. Resolve its checkout with `phub path oh-my-pi`; the categorized Linux location is `Personal/agents/oh-my-pi`. Origin is `git@github.com:ITCups/oh-my-pi.git`; upstream is `https://github.com/can1357/oh-my-pi.git`.

## Branch and ownership

`itcups/18.19.0` starts at upstream release commit `76542fb483`. The fork's newer `main` remains unchanged; moving to that version is a separate port, not a prerequisite for preserving the installed 18.19.0 changes. Develop and push native fixes here, not in npm installations, AI-Agents patch helpers, `.venv` source snapshots or private runtime copies.

AI-Agents owns personal instructions, model routing, managed installer/launcher, tracker/usage capture, completion-validation adapter and acceptance policy, Atlas host/transport integration and recovery journals. It consumes this source through `install-omp --omp-source PATH`; normal owner installs also resolve Project Hub slug `oh-my-pi` and retain the selected source. Configuration/auth/history do not belong in this fork.

## Coordination dialog observation

`AgentSession.hasPendingUserInteraction` and optional extension context method
`ctx.hasPendingUserInteraction()` expose the native `waitForUser` counter without
reading dialog contents or granting input authority. The observation stays true
until every nested user wait settles, including rejection. Native mode bindings
provide the observation; an unbound/older host returns `undefined` or has no method,
which is unknown rather than evidence that dialogs are closed.

Reason-bound tracker activation belongs to AI-Agents. Its eager-wake adapter must
defer on true/unknown dialog state, in addition to preserving owner Stop, active
tools and plan-review guards. This native source change is not an installation,
reload or activation of existing sessions.

## Migration inventory

| Source family | Maintained destination | Disposition |
| --- | --- | --- |
| Active prepared 18.19.0 accounting | `packages/agent/src/{agent-loop,agent,types}.ts`, `packages/ai/src/types.ts` | Native invocation UUIDs preserved across callbacks/persistence and failures |
| Active Codex provider diagnostics | `packages/ai/src/providers/{openai-codex-responses,provider-attempt}.ts`, `stream.ts`, `types.ts`; coding-agent SDK/extension APIs | Actual transport-attempt observation preserved, not interpreted as billing |
| Active completion validation | coding-agent CLI, extension runner/types, task dispatcher/policy, session setters | Native closure gate, role provenance and effective no-spawn policy |
| Separate stable native-control source | coding-agent `src/local-control/`, `src/modes/controllers/extension-ui-controller.ts` | Opt-in broker; no host/service auto-start |
| Unpushed local 18.16 streaming commit `c0931ac7079c1f4e3661644594ecd237e127f6d1` | TUI streaming sink, all coding-agent sink callers and configured-window regression | Ported to 18.19, preserving upstream line-aware metadata |
| Historical 18.14.2 streaming manifest | `maintenance/legacy-native/streaming-limits-18.14.2.json` | Provenance only; never apply these old full-file pins to the maintained branch |
| Historical Windows 18.18 accounting manifest | `maintenance/legacy-native/accounting-18.18.0.json` | Same portable accounting behavior is in current source; old Windows deployment/recovery stays in AI-Agents |
| Pending Atlas persistent/Windows native variant from AI-Agents worktree `atlas-client-integration` | `maintenance/legacy-native/atlas-persistent/` | Preserved exact source/patch snapshot, not activated over the stable native-control API; original staged worktree unchanged |

`maintenance/legacy-native/inventory.json` records exact hashes and provenance of preserved variants. These are historical/pending evidence, not a second active source tree. Any future integration edits belong in this fork and need their own behavior checks. A family-budget capability is not claimed: no matching native implementation was found in the bounded source inventory.

Native proof scenarios now live in `maintenance/probes/`; the broker regression lives in `packages/coding-agent/test/native-dialogs.test.ts`. AI-Agents retains integration-specific checks against the registered source.

## Prepare and use

Install the pinned dependencies without lifecycle scripts:

```sh
bun install --frozen-lockfile --ignore-scripts
```

Use the matching platform native addon through the upstream native build/setup instructions or the exact-version published `@oh-my-pi/pi-natives-<platform>` package. This Linux migration reuses the already-installed 18.19.0 Linux x64 addon as a local untracked dependency link; it is not a source dependency on the old prepared runtime.

From AI-Agents:

```sh
bash ./install-omp.sh --omp-source "$(phub path oh-my-pi)" --tracker --preview
bash ./install-omp.sh --omp-source "$(phub path oh-my-pi)" --tracker --apply
```

Existing account/model/proxy choices remain in the managed profile. The installer prints a recovery manifest. New managed launches use this checkout; existing processes are not restarted. Keep recovery copies until old processes exit normally. Do not force-push or replace the upstream branch.

## Completion and reminder recovery

Stop-hook blocks consume a finite continuation allowance, including hidden turns.
Todo reminder budgets survive hidden/synthetic prompts and intervening quiet stop
passes. Only admitted owner work (prompt, steer, follow-up or manual continue) may
rearm them; rejected/dropped input and agent-attributed continuations cannot.
Owner Stop/abort and infrastructure pauses yield without completing unfinished todos.

Extensions may return `{ decision: "pause", reason: "..." }` from `session_stop`.
Pause dominates block/continue results and built-in reminders; its reason is shown
as a warning. It is not a validation receipt or permission to close tasks/plans.
`agent_end.stopGuardsSettled` acknowledges only a normal guarded settlement with no
unfinished native todos, queued input, pause or continuation. Side-effectful receipt
finalization belongs after that acknowledgment, never during stop-hook proposals.

The AI-Agents adapter persists registration/snapshot failures separately from
successful receipts. Preserve its failed input scope, repair the reported cause,
then explicitly retry registration. Refresh its bundle through AI-Agents'
`bash ./install-omp.sh --integrations-only --preview`; apply only after owner
approval, retaining the printed restore manifest. A source CLI needs no global
package rebuild. Already loaded sessions retain their modules; use a fresh session
after an approved refresh rather than restarting existing work.


## Completion owner confirmation

The optional `ctx.completionValidation` v2 bridge additionally exposes:

```ts
const action = {
  kind: "correction" as const, // or "resume"
  scopeId: "registered-scope",
  originalTaskId: "original-owner-entry",
  before: canonicalBeforeState,
  after: canonicalProposedState,
  explanation: "Differences, unknowns, recommendation, and what this gate blocks.",
};
const api = ctx.completionValidation;
if (!api?.capabilities().ownerConfirmation) {
  // Keep the affected gate; independent authorized implementation can continue.
} else {
  const decision = await api.confirmOwnerAction(action, signal);
  if (decision.status === "approved" && decision.receiptId &&
      api.consumeOwnerAction(decision.receiptId, action) === "authorized") {
    // Apply the exact state mutation synchronously, without an intervening await.
  }
}
```

`before` and `after` must canonically encode the full managed state, including
scope revision, original requirements, amendment/resume and dispatch identity.
The native bridge binds all six fields to its session and tree navigation epoch.
The adapter must recheck its current state before consumption; the host cannot
infer state privately owned by an extension. Consumption returns `authorized`,
`already_consumed`, or `rejected`; only the first permits a new mutation/dispatch.
`already_consumed` is an idempotent acknowledgment, not another grant. Existing
native child/model permissions and downstream cancellation still apply.

The local TUI uses the real native question form with rejection selected by
default and a two-minute inactivity timeout. Only its explicit submit callback
can produce a bound affirmative decision. Display, timeout (even with approval
selected), cancel, regular `ask` HTML/results, broker/collaboration replies and
serialized provenance never authorize. Headless/RPC hosts without this surface
return `unsupported`; other negative statuses are `rejected` and `stale`.
Stop, branch/tree navigation, altered proposals and another session invalidate
authority. Custom `completion_owner_decision` and
`completion_owner_decision_consumed` entries retain audit provenance without
changing owner chat attribution or original anchors. They are not live grants
after reload. Genuine owner chat authorization remains an adapter-supported
alternative; no digest typing is required for this native form.

For audit snapshots, `await api.verifyOwnerAction(receiptId, action)` returns
`{status: "verified", evidence: {version: 1, receiptId, sessionId,
decisionEntryId, consumptionEntryId, action, provenance:
"native-local-form-explicit-submit"}}`, or `{status: "rejected"}`. It verifies
historical consumption only; it never authorizes another correction, resume or
dispatch, including after Stop or reload. Both uniquely identified signed records
must occur in order on the current branch and match the exact action/session;
their native entry IDs and parent IDs are authenticated, preventing branch-copy
transplants.
Unsigned old records, forged custom entries, duplicate receipts and missing keys
are rejected.

Persistent sessions retain a private HMAC key in
`<session-file>.owner-confirmation-key` (created with mode 0600). Preserve this
sidecar with its session when backing up or moving it; absence makes historical
verification unavailable, not approved. In-memory sessions retain no disk key.
This authenticates evidence against arbitrary journal/custom-entry prose, not
against trusted extensions or tools with arbitrary same-user filesystem/code
access. Those capabilities already cross the native host trust boundary.

## Focused verification

From this checkout, proof outputs may be written to a private temporary directory:

```sh
bun maintenance/probes/completion-boundary.ts "$PWD"
bun maintenance/probes/accounting.ts "$PWD" /tmp/omp-accounting-proof.json
bun maintenance/probes/provider.ts "$PWD" /tmp/omp-provider-proof.json
bun test packages/coding-agent/test/native-dialogs.test.ts packages/coding-agent/test/streaming-output-configured-windows.test.ts
bun test packages/coding-agent/test/agent-session-stop-guard-budget.test.ts packages/coding-agent/test/agent-session-session-stop-will-continue.test.ts packages/coding-agent/test/agent-session-todo-reminder-loop.test.ts packages/coding-agent/test/extensions-runner.test.ts
bun packages/coding-agent/src/cli.ts --capabilities
```

These deterministic scenarios use isolated profiles, synthetic providers and/or loopback servers, not paid inference. Windows activation and the pending persistent-host variants are not implied by a Linux check.

## Atlas native port — isolated source, not activation

Branch `atlas-client-integration` ports the persistent native SDK API, attachment fences, conservative idle evidence and AgentSession admission/outer-transition hooks from the archived variant into maintained source. The existing controller registration/dialog integration is retained, not patched again. Python/CJS machine hosting, transport, enrollment and recovery remain AI-Agents adapters.

AI-Agents now consumes a committed, complete fork snapshot with its own workspace dependencies and critical-source receipt rather than applying SDK patch manifests. This remains source-only: no installed runtime, service, existing terminal or live history is changed. Linux completion is independent of the parked Windows adapter. Its source handoff is secured locally through commit `1e36b13`; the Windows worker is released. Native Windows execution remains held after owner-observed focus-stealing terminal windows.

Focused source checks: native dialog/real-tmux attachment/idle continuity tests passed16 cases. The overlapping SDK transition suite, including a new real-AgentSession regression rejecting direct Bash and identity replacement after Stop while permitting another session, passed16 cases/69 assertions. Dependencies were installed with the frozen lockfile and scripts disabled; the matching18.19.0 Linux modern addon is linked locally at `packages/natives/native/pi_natives.linux-x64-modern.node`. An initial shared dependency-directory alias made package imports resolve the original checkout, so its31-case pass is not port verification. After isolated dependency setup, one collection failed because workspace native loading bypasses the optional platform package; the explicit addon link repaired that setup failure before the16-case SDK check. No model request, owner-session migration, installation, deployment or push.

### Strict native history ownership

Only explicitly enrolled interactive native hosts opt into strict session ownership. They use the existing OS session lease, fail closed when it is unavailable, and reject departed histories rather than silently forking. Ordinary SDK/CLI ownership semantics remain unchanged.

Strict adoption acquires the target lease before rereading its authoritative history. The original lease remains held through both direct manager adoption failures and complete outer SDK transition rollback. Destination moves require the same fail-closed lease capability. Direct adoption failure restores the previous manager identity and path before releasing its retained original lease.

The focused startup/adoption/move and overlapping-transition checks passed 25 cases/110 assertions before the final direct-adoption repair. Its focused ownership regression file then passed 5 cases/25 assertions, including a separate process proving that blob-resolution failure cannot release the original history to another owner. Full prepared-snapshot and host checks follow in the AI-Agents integration record; these source checks do not establish Windows execution or activation.

### Windows launch-safety source continuation

The Windows continuation retained exact Linux merge `20bd966f8247ea985a0265f80eac548d6f004218` in a fresh isolated worktree, not newer fork main. It adds hidden startup to noninteractive image-exposure and direnv subprocesses, and `CREATE_NO_WINDOW` to captured Windows Git/hook execution at the existing shared child-policy boundary. Unix session detachment is unchanged. AI-Agents separately removes inherited console descriptors from node-pty's IPC-only cleanup helper; no dependency or installed SDK copy is patched.

Bounded independent source review found no concrete regression. The actual direnv/tunnel functions passed simulated subprocess scenarios preserving captured output, nonzero exit and URL readiness; TypeScript transpilation passed. Rust compilation and native descendants/no-popup behavior are not verified. The owner execution hold remains: ask before Windows hosts/proofs, and do not install, deploy, restart or migrate sessions under this source task.
The resumed integration merges the current `itcups/18.19.0` maintenance branch without upgrading upstream. Focused ownership, real-tmux attachment, idle, dialogs and stop-budget checks pass38 tests/663 assertions against this integrated source. The owner now authorizes verified task-branch publication and reversible Linux activation for future launches; existing sessions remain untouched and Windows native execution remains held.

The installed future-launch binding subsequently proved to select `integration/lifecycle-activation` at `bbc174ed65`, not the maintenance branch alone. Integrate that complete source before changing launchers; do not replace its lifecycle observations or active wake behavior with the earlier Atlas snapshot. The combined Atlas/activated-runtime source passes43 focused tests/688 assertions, including lifecycle provider observations, native controls, user interaction and mutation metrics. Existing loaded sessions are not restarted by this source merge.

### Deterministic native idle lifecycle composition

The internal `NativeIdleController` owns elapsed proof, timer cancellation and epoch admission. Production constructs it with the real boot clock and unreferenced30-second scheduler; observation freshness independently keeps the real boot clock. The production24-hour threshold,45-second continuity limit, exact connector ACK and native infrastructure checks, and final Windows broker CAS are unchanged. No CLI/environment/transport clock override is available.

Nine controller consumer/race cases plus the four existing continuity cases pass on Windows (13 tests,43 assertions). Test fixtures may compose only the real controller constructor with instance-local elapsed timing in a disposable process before loading the actual CLI. They must not edit a prepared snapshot, mock observation/OS/broker evidence or relabel these component checks as actual-host shutdown. The AI-Agents continuation owns that separate zero-inference normal-teardown/exit proof and immutable schema2 snapshot receipt.
