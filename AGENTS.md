# AGENTS.md — Oh My Pi

**Evolving Document:** This file (and its `.agents/` companions) evolves as
the project progresses — it is not a one-time snapshot written at project
start and left to drift. Any change to it must be confirmed with the user
before being written; do not silently update it as a side effect of
unrelated work, and do not batch AGENTS.md edits into an unrelated commit
without calling them out.

## Session Start

- Load the `lessons-learned` skill and read the user and project root lesson catalogs if present. Root indexes list topics; open only matching topic indexes and lesson details, following the skill's lookup rules.
- Before any ssh/API call to a device, API, or host: load the `live-system-safety` skill, check `docs/targets/` (`ls` it — filenames are `<kind>_<id>.md`) and follow its access notes; ask for credentials up front if it says they are required.

For work affecting supported capabilities, load `project-capabilities`; if a catalog exists, read its root index and only relevant area/record entries before editing. Identify affected promises and variants. Do not initialize a missing catalog without an explicit request.

**Strategy reset:** Before another similar attempt, load `investigation-docs` and perform its
bounded strategy-reset procedure after two well-formed falsifications of the same causal model,
or two consecutive iterations with neither decision-relevant learning nor consumer-visible
improvement. Contradictory diagnostics require immediate evidence reassessment. Learning must
resolve a named uncertainty, eliminate a plausible explanation, or advance a required acceptance
gate—not merely change a metric. Record meaningful strategy experiments as they occur, starting
with the first, in the existing investigation or owning handoff record. Consult that attempt/evidence
ledger before repeating an approach; parameter changes, task names, agents and sessions do not
reset its history.
Compile mistakes, transient infrastructure failures, invalid instrumentation/accounting runs and
ordinary regression repairs do not count toward either strategy-reset trigger unless their
evidence challenges the causal approach itself. Preserve these failures separately; they are not
successful experiments or evidence that the strategy failed. Reassessment may justify continuation
with a distinct falsifiable experiment; it does not authorize weaker acceptance, a rewrite,
larger budgets or additional agents.


## Project Goal

Oh My Pi is a terminal coding agent with a multi-provider model client, agent
runtime, terminal UI and Rust-backed tools. This owner fork maintains native
runtime behavior; AI-Agents owns managed installation, shared policy and adapters.

## Architecture Overview

This repo contains multiple packages, but **`packages/coding-agent/`** is the primary focus. Unless otherwise specified, assume work refers to this package.

**Terminology**: When the user says "agent" or asks "why is agent doing X", they mean the **coding-agent package implementation**, not you (the assistant). The coding-agent is a CLI tool — questions about its behavior refer to code in `packages/coding-agent/`, not your current session.

## Project Structure

```text
packages/
  ai/             # Multi-provider LLM client with streaming support
  catalog/        # Bundled models, provider descriptors, identity/classification
  agent/          # Agent runtime with tool calling and state management
  coding-agent/   # Main CLI application; primary focus
  tui/            # Reactive JSX, terminal/native renderers, terminal driver, text/theme
  natives/        # Bindings for native text/image/grep operations
  stats/          # Local observability dashboard (omp stats)
  omptype/        # ArkType-compatible schema validation with lazy JIT runtime
  utils/          # Shared logger, streams and temporary-file utilities
crates/natives/   # Performance-critical Rust native operations
scripts/          # Setup, verification, generation and release entrypoints
.agents/          # Project rules, style, commands and requirements
```

## Lessons Learned

Learned project rules belong in `.agents/lessons/` when initialized by the
`lessons-learned` skill. Read its root catalog when present, then only matching
topics/details. Remote access notes belong in `docs/targets/` when present.
Do not create lesson records or access notes by inference.

## Domain Reference

- Model/provider policy: `packages/catalog/src/compat/rules/README.md` and `.agents/RULES.md`.
- Contribution requirements: `CONTRIBUTING.md` and `.github/PULL_REQUEST_TEMPLATE.md`.

## Change Checklist

Before treating a change as finished:

- **Changelog** — for user-visible or behavior-changing work, load `changelog` and add a brief entry under the affected `packages/*/CHANGELOG.md` Unreleased section now; follow `.agents/COMMANDS.md#changelog`.
- **README and capabilities** — when setup, commands, operation or user-facing behavior changes, load `readme-maintenance` and update relevant README/docs now. Load `project-capabilities` for supported-behavior changes; maintain an existing catalog, but never initialize one without an explicit request.
- **Investigation** — if the change came from an investigation, load `investigation-docs` and update its owning record, including rollout and verification limits.
- **Backlog** — for placeholders, missing dependencies or unfinished/out-of-scope needs, load `backlog`; obtain approval before creating candidates.
- **Lessons** — for corrections, repeated instructions or access discoveries, load `lessons-learned` and raise its batched proposals before finishing.

## Reference Files

Read relevant companions before acting; a link is navigation, not a claim that the
client automatically loads companion contents.

| File | When to consult |
|---|---|
| `.agents/RULES.md` | Before changes or integration: worktrees, GitHub authority, central utilities, catalog/generated-file policy |
| `.agents/CODE_STYLE.md` | Before implementation or tests: TypeScript/Bun, workers, logging, UI, Rust profiles, test contracts |
| `.agents/COMMANDS.md` | Setup, checks, tests, generation, changelog attribution and releases |
| `.agents/REQUIREMENTS.md` | Runtime, native toolchain and dependency sources |

## Skills

| Skill | When to use | Project settings |
|---|---|---|
| agent-guidance | Explicitly requested project-guidance maintenance | Canonical template in AI-Agents; receipts: `docs/agent-guidance/`; approve concrete diffs |
| changelog | Before finishing tracked changes | Per-package `packages/*/CHANGELOG.md`; Unreleased; package versions and workspace catalog in `package.json` |
| readme-maintenance | Setup, commands, usage or operation changes | Relevant root/package README and owner-fork maintenance docs |
| lessons-learned | Session start, corrections and access discoveries | `.agents/lessons/` and `docs/targets/` when present; no implicit initialization |
| live-system-safety | Before live/remote operations | Preserve runtime sources and active sessions; no destructive remote operations |
| project-capabilities | Capability questions or supported-behavior changes | Use an existing catalog only; explicit initialization required |
| investigation-docs | Nontrivial debugging or strategy reset | Keep evidence in the owning investigation/handoff record |
| backlog | Missing dependencies, unfinished or out-of-scope needs | Approval required for new candidates |
