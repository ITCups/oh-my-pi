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
`python3 oh-my-pi/install.py --integrations-only --preview`; apply only after owner
approval, retaining the printed restore manifest. A source CLI needs no global
package rebuild. Already loaded sessions retain their modules; use a fresh session
after an approved refresh rather than restarting existing work.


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
