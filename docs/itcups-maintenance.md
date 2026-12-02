# ITCups native OMP maintenance

This fork is the authoritative native source. Resolve its checkout with `phub path oh-my-pi`; the categorized Linux location is `Personal/agents/oh-my-pi`. Origin is `git@github.com:ITCups/oh-my-pi.git`; upstream is `https://github.com/can1357/oh-my-pi.git`.

## Branch and ownership

`itcups/18.19.0` starts at upstream release commit `76542fb483`. The fork's newer `main` remains unchanged; moving to that version is a separate port, not a prerequisite for preserving the installed 18.19.0 changes. Develop and push native fixes here, not in npm installations, AI-Agents patch helpers, `.venv` source snapshots or private runtime copies.

AI-Agents owns personal instructions, model routing, managed installer/launcher, tracker/usage capture, completion-validation adapter and acceptance policy, Atlas host/transport integration and recovery journals. It consumes this source through `install-omp --omp-source PATH`; normal owner installs also resolve Project Hub slug `oh-my-pi` and retain the selected source. Configuration/auth/history do not belong in this fork.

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

## Provider-prefix metadata reproduction — 2026-11-29

Run `bun test packages/coding-agent/test/sdk-autolearn-skill-notice.test.ts`.
The isolated SDK sends real serialized chat-completions request bodies to an
intercepted local test transport; no external provider requests or production
settings are used. **10 tests pass, 57 assertions.**

Registry-only skill reloads, role advertisement updates and same-name device
refreshes preserve the existing prefix. This is not a guarantee for every
automatic settings update: SDK discovery/extension settings listeners call the
rebuilding `refreshSkillsAndCommands()` API. The tests now reproduce both:
removing a configured skill root rebuilds the catalog and absorbs a pending role
advertisement; changing configured extension sources refreshes skill summaries.
Explicit refresh controls also reproduce prefix mutation.

Historical evidence in the `agent-tracker` investigation attributes Nov24's three
events to the managed installation that removed Codex skill roots, Nov25's skill
summary event to a managed installation adding the completion extension, and the
device-summary event to disposal/resume. Recovery manifests and native journal
timestamps support attribution; no historical refresh caller stack survives.
Registry-only tests initially missed the settings-listener path; preserve that
distinction when interpreting results. A provider cache miss or exact avoided
quota cost is not established by the offline transport.

No blanket runtime freeze or additional logging was added: the retained evidence
and watcher reproductions explain these cases. Permission/safety behavior is
unchanged. An initial device fixture omitted `loadMode: "discoverable"` and failed
its initial-catalog precondition; the corrected fixture exercises actual mounting.
87 adjacent pre-existing regressions also passed before the new coverage.
Tests/docs remain source-only and uncommitted; no install/restart/deploy is implied.
