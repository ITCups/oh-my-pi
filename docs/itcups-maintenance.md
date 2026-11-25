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

## Focused verification

From this checkout, proof outputs may be written to a private temporary directory:

```sh
bun maintenance/probes/completion-boundary.ts "$PWD"
bun maintenance/probes/accounting.ts "$PWD" /tmp/omp-accounting-proof.json
bun maintenance/probes/provider.ts "$PWD" /tmp/omp-provider-proof.json
bun test packages/coding-agent/test/native-dialogs.test.ts packages/coding-agent/test/streaming-output-configured-windows.test.ts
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
