# @oh-my-pi/pi-coding-agent

Core implementation package for the `omp` coding agent in the `omp` monorepo.

For installation, setup, provider configuration, model roles, slash commands, and full CLI reference, see:

- [Monorepo README (local)](../../README.md)
- [Monorepo README (GitHub)](https://github.com/can1357/oh-my-pi#readme)

Package-specific references:

- [CHANGELOG](./CHANGELOG.md)
- [MCP configuration guide](../../docs/mcp-config.md)
- [MCP runtime lifecycle](../../docs/mcp-runtime-lifecycle.md)
- [MCP server/tool authoring](../../docs/mcp-server-tool-authoring.md)
- [DEVELOPMENT](./DEVELOPMENT.md)

## Session switching for extensions

Main-session extension contexts expose `sessionSwitching` when supported, including the local root sessions used by TUI, ACP, print, and RPC modes. Worker-homed subagent handles do not expose this main-session facade; their profiles remain fixed. Version 1 provides `snapshot`, `resolveExact`, `queue`, `cancel`, `onBoundary`, `onSelection`, `onReceipt`, `persistState`, and `readState`. A queued exact model/effort pair is considered at an awaited inference boundary, not while a foreground tool batch is running. Selection notifications describe intent, including owner reselection of the same value; they do not themselves prove the resulting selection.

For model-identity changes, admission also estimates the replay history and tools prepared for the exact target. If a native compaction boundary cannot be reconstructed safely, the switch is refused. Switch-driven compaction uses only the current authorized model; it does not fall back to another model or an unverified custom remote endpoint. Ordinary manual compaction keeps its configured fallback behavior.

Automated transitions require a durable native session journal; ordinary in-memory selection remains available without one. Context counts are estimates, and resolved effort is not provider attestation. Session entries include `session_switching_receipt`, `session_selection_intent`, `session_request_selection`, and `session_switching_state`; switch-compaction requests are recorded as `session_switch_compaction_request` and link to a `model_usage` entry when sufficient counters are available. Missing provider counters remain unknown.

After a captured main or descendant request or conventional switch-compaction request is persisted, `session_request_usage` links its native attempt and selection to the exact assistant or `model_usage` entry. Its `requestId` is the observed provider response ID, or null when unavailable; neither that ID nor the selected effort is provider attestation. Remote compaction and missing or mismatched responses do not produce this link.

New switching journal records carry `journalRevision`, the entry's zero-based append position in the full native session journal, including off-branch entries. Older records without this field have no native ordering witness.

Trusted native SDK owners of a finite root observation may call `sealTaskFamilyObservation()` after the root and descendants settle. It fences later family requests and admissions and journals `session_family_closure` membership; it does not imply success. Sealing is refused for active or unwitnessed descendants, family worker loss, or untracked side inference and ordinary compaction. Remote switch compaction also prevents sealing. Interactive sessions do not seal automatically.

If the applied receipt cannot be persisted after the model/effort pair has changed, the facade emits an in-memory `failed` receipt with `reason: "applied_receipt_persistence_failed"` and `durable: false`, then disables further automatic transitions for that session. The pair may already have changed; no rollback over a newer owner selection is attempted. Owner selection and ordinary inference remain available. Partial compaction counters are retained with `usageComplete: false` and are not promoted to complete native usage.

## Bash visualization

Embedded-shell calls default to Python-like **Pseudo**; switch to **Raw** for the original command. Syntax appears incrementally as the shell compiles it. Active commands retain their colors while inactive code fades; only failures get `×`. Values appear beside each variable's latest observed setter.

In Tern, the toggle and menu stay in the command segment; replay controls live in the inspector. In the inspector, `v` toggles Raw/Pseudo; `c/i/d/e/u` toggle color, inline variables, idioms, effects and embedded programs; `s` splits original/Pseudo. Space plays or pauses retained execution, arrows step, `r` resets, `l` returns live, and `−/+` changes speed. Escape closes.

Replay retains up to 20,000 records, 2 MiB output and 8 MiB payload; evictions are indicated. Effect badges are heuristic, not safety guarantees. Remote-script interiors are marked untraced; PTY/user-shell calls keep their plain command view.

## Memory backends

The agent supports three mutually-exclusive memory backends, selected via the `memory.backend` setting (Settings → Memory tab, or `~/.omp/config.yml`):

- `off` (default) — no memory subsystem runs.
- `local` — existing rollout-summarisation pipeline; writes `memory_summary.md` and consolidated artifacts under the agent dir.
- `hindsight` — talks to a [Hindsight](https://hindsight.vectorize.io) server (Cloud or self-hosted Docker), retains transcripts every Nth user turn, recalls memories on the first turn of a session, and exposes `retain`, `recall`, and `reflect`.

### Hindsight quickstart

1. Run a Hindsight server (Cloud or `docker run -p 8888:8888 ghcr.io/vectorize-io/hindsight:latest`).
2. Set `memory.backend = "hindsight"` and `hindsight.apiUrl = "http://localhost:8888"` (or your Cloud URL).
3. Optional environment overrides (env wins over settings):
   - `HINDSIGHT_API_URL`, `HINDSIGHT_API_TOKEN` — connection
   - `HINDSIGHT_BANK_ID`, `HINDSIGHT_DYNAMIC_BANK_ID`, `HINDSIGHT_AGENT_NAME` — bank addressing
   - `HINDSIGHT_AUTO_RECALL`, `HINDSIGHT_AUTO_RETAIN`, `HINDSIGHT_RETAIN_MODE` — lifecycle
   - `HINDSIGHT_RECALL_BUDGET`, `HINDSIGHT_RECALL_MAX_TOKENS` — recall sizing
   - `HINDSIGHT_BANK_MISSION`, `HINDSIGHT_DEBUG`

Switching backends mid-session immediately replaces the live backend, memory tools, listeners, and system-prompt context. Existing users with `memories.enabled = true|false` are migrated to `memory.backend = "local"|"off"` exactly once on first launch; afterward, `memory.backend` is the sole runtime selector.
