# Gemma handoff fails in a default launch

- **Started:** 2026-12-10
- **Affected:** Guarded native 19.5.0 task scheduling on Windows and Linux when an operator grants an exact foreground cross-provider pair.
- **Scope:** Fix native scheduling, not grant eligibility. No profile permission, async setting, Atlas dispatcher, or published artifact changes are part of source verification.

## Evidence

The Windows managed CLI found both Gemma models and all four approved OpenAI Codex destination models. Both platforms had persisted pairs and passed the file-level resolver checks, but both defaulted to `async.enabled: true`. A Windows default-launch smoke had no settled child; using only a session overlay with async disabled, the same standard Gemma variant completed an exact Luna Low handoff. The 128k live probe timed out; this does not establish a model or routing fault.

`TaskTool` normally submits a non-blocking item to the async manager, whose worker sets `detached: true`. Native guarded dispatch refuses detached cross-provider routes. The model cannot select foreground execution through the wire schema; `blocking` normally comes from the assigned agent definition. The mismatch is between scheduling and admission, not a missing route grant.

## Fix constraints

Use the native root context, current active parent, exact persisted/effective pair and ordinary per-call grant when selecting scheduling. Only the matching item becomes inline; ordinary siblings remain async. Do not start a matching foreign item speculatively on streamed arguments. Leave fresh reservation, current setting rechecks, managed hook decisions, no-fallback enforcement, and detached/eval/nested/revival denial intact. Use a deterministic `TaskTool` regression with real native family admission and a stub executor, not a live subscription call to diagnose scheduler behavior.

## Verification and rollout

The regression reproduced an empty inline result on the baseline. The fix passed 122 focused task tests (normal and streamed defaults, ordinary async sibling adoption, guarded admission, speculative and detached denial, executor exact-model behavior, and workpool), the coding-agent typecheck, and scoped lint. Independent authority review found no grant bypass. Scheduling review identified missing default and sibling-adoption coverage, which was added and verified.

A one-shot Windows source launch inherited the installed profile's normal async settings, without the foreground overlay. Standard Gemma completed a real `openai-codex/gpt-6-luna:low` child request and returned the expected synthetic result.

[The scheduler fix](https://github.com/ITCups/oh-my-pi/commit/bddbc578613980decdbc6730336ac42498e75896) shipped in [19.5.1](https://github.com/ITCups/oh-my-pi/commit/33567379e5bf249d0596682356e1697d0f7f7203) on 2026-12-10. Both published binaries passed standalone smoke. The managed launcher update preserved profile grants and async defaults, all prior releases, and running sessions.

| Affected target | Deployment | Installed verification |
| --- | --- | --- |
| Windows workstation | Managed launcher selects 19.5.1 | Local fixture: exact inline success with async enabled; revoked grant denied before model dispatch. Live probe timed out. |
| Linux `itcupsserver` | Managed launcher selects 19.5.1 | Local fixture: exact inline success with async enabled; revoked grant denied before model dispatch. Live probe timed out. |

The local fixture drains the async job after revocation and asserts no request to the child model; the spawn acknowledgment alone is not a successful admission. The bounded live probes left no matching smoke processes; live acceptance through the installed launchers and for the 128k variant remains unverified. Linux Atlas, which has a separate launch snapshot, remains on 19.4.10 and was not restarted. To restore the prior 19.5.0 launcher selections, use the matching AI-Agents installer journal under `~/.omp/ai-agents/backups/`: `6fb0045c0de044f9850cc30831cc11a8` on Windows, `cfa32a43587143b3a290518416d86dbb` on Linux.
