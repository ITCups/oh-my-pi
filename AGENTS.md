# AGENTS.md — oh-my-pi (ITCups Fork)

**Evolving Document:** This file (and its `.agents/` companions) evolves as
the project progresses — it is not a one-time snapshot written at project
start and left to drift. Any change to it must be confirmed with the user
before being written; do not silently update it as a side effect of
unrelated work, and do not batch AGENTS.md edits into an unrelated commit
without calling them out.

---

## Session Start

- Load the `lessons-learned` skill and read the user and project root lesson catalogs if present. Root indexes list topics; open only matching topic indexes and lesson details, following the skill's lookup rules.
- Before any ssh/API call to a device, API, or host: load the `live-system-safety` skill, list `docs/targets/` (filenames are `<kind>_<id>.md`), and follow its access notes; ask for credentials up front if it says they are required.
- **Capabilities:** For work affecting supported capabilities, load `project-capabilities`; if a catalog exists, read its root index and only relevant area/record entries before editing. Never initialize a missing catalog without an explicit request.
- **Strategy reset:** After two well-formed falsifications of the same causal model, two consecutive iterations with no decision-relevant learning or consumer-visible improvement, or contradictory diagnostics, load `investigation-docs` and perform its bounded strategy-reset procedure before another similar attempt.
- **Diagnostic readiness:** When diagnostic gaps or environment limits materially obstruct achieving the user's intended outcome, name the concrete obstacle and recommend activating `project-autonomy` (never auto-activate or build tooling without explicit owner approval).

---

## Project Goal

`oh-my-pi` (`omp`) is a Bun/TypeScript and Rust monorepo implementing a terminal-based AI coding agent, multi-provider LLM client, model catalog, TUI renderer, and native text/grep/shell runtime.
This ITCups fork (`itcups/18.19.0`) is the authoritative native source for ITCups extensions and fixes (invocation accounting, Codex transport diagnostics, completion validation, local-control broker, streaming fixes) consumed by AI-Agents and published to Project Hub's Release Store.

---

## Architecture Overview

- **Default focus:** `packages/coding-agent/` is the primary focus unless otherwise specified.
- **Terminology:** When the user says "agent" or asks "why is agent doing X", they mean the **coding-agent package implementation** (`packages/coding-agent/`), not you (the assistant).
- **Layered monorepo:** TypeScript packages under `packages/*` run on Bun and call into Rust native bindings (`packages/natives` → `crates/pi-natives` and sibling `crates/pi-*`). Model/provider policy is compiled from KDL rules (`packages/catalog/src/compat/rules/`) into `rules.json` rather than hard-coded in TypeScript.
- **Fork boundary:** Native runtime code lives in this repo; personal instructions, model routing, managed installer/launcher, tracker capture, and profile config live in AI-Agents (see `docs/itcups-maintenance.md`).
- **Nested subproject:** `python/robomp/` has its own `python/robomp/AGENTS.md` for the self-hosted GitHub triage bot.

---

## Project Structure

```
oh-my-pi/
├── .agents/                  # Agent rules, code style, commands, requirements, and domain reference
├── packages/                 # Bun/TypeScript workspace packages (16 packages)
│   ├── coding-agent/         # Main CLI application (primary focus)
│   ├── ai/                   # Multi-provider LLM client with streaming support
│   ├── catalog/              # Bundled models.json, KDL compat rules, provider descriptors
│   ├── agent/                # Agent runtime with tool calling and state management
│   ├── tui/                  # Terminal UI library with differential rendering
│   ├── natives/              # JS/TS bindings for native Rust text/image/grep/vcs ops
│   ├── stats/                # Local observability dashboard (omp stats)
│   ├── omptype/              # ArkType-compatible schema validation with lazy JIT runtime
│   ├── utils/                # Shared utilities (logger, streams, temp files, env)
│   └── ...                   # browser-relay, collab-web, metaharness, mnemopi, snapcompact, wire, typescript-edit-benchmark
├── crates/                   # Rust workspace crates (pi-natives, pi-shell, pi-vcs, pi-ast, pi-edit, vendor/, etc.)
├── docs/                     # Architecture, protocol, tool, provider, and ITCups maintenance docs
├── maintenance/              # Fork probes (maintenance/probes/) and legacy native provenance snapshots
├── scripts/                  # Build, test, codegen, release, and Project Hub publishing scripts
├── python/robomp/            # Self-hosted GitHub triage bot (see python/robomp/AGENTS.md)
└── sdk/                      # Language SDKs (e.g. sdk/python/omp-rpc)
```

---

## Lessons Learned

Learned project rules live in `.agents/lessons/` — root `INDEX.md` lists topics; consult a
matching topic index, then lesson details only when their **When:** triggers match. Remote devices/APIs/hosts:
`docs/targets/`. Procedure: the `lessons-learned` skill.

---

## Domain Reference

- **Catalog import convention:** Import catalog _values_ from `@oh-my-pi/pi-catalog/<module>` — never via `@oh-my-pi/pi-ai`. Type-only imports of `Model`, `Api`, `ThinkingConfig`, `Effort`, etc. from `@oh-my-pi/pi-ai` are fine.
- **Model/provider policy:** Lives in KDL under `packages/catalog/src/compat/rules/`, compiled via `bun run gen:compat` into `rules.json`. Never hard-code model/provider policy in TypeScript or hand-edit generated `models.json` / `rules.json`.
- **Detailed lookup tables** (Bun-over-Node table & patterns, KDL ownership strata, Rust build profiles, changelog/release workflow) live in `.agents/REFERENCE.md`. Fork-specific native maintenance & probes live in `docs/itcups-maintenance.md`.

---

## Change Checklist

Run through this before treating any change as finished — these are easy to skip mid-task and are not optional just because the user didn't mention them:

- **Changelog** — if this change is user-visible or behavior-changing, add the one-line entry under `## [Unreleased]` in the affected `packages/*/CHANGELOG.md` now — load the `changelog` skill. Do not wait to be asked, and do not defer it to "later in the session."
- **README** — if this change affects setup, usage, commands, or user-facing behavior, update `README.md` now — load the `readme-maintenance` skill. Do not wait to be asked.
- **Investigation doc** — if this change came out of an investigation, update its doc (status, fix, rollout) — load the `investigation-docs` skill.
- **Backlog** — if this task left placeholders, stubs, hardcodes, or missing dependencies, or hit something out of scope or needing a human: load the `backlog` skill and ask the one batched candidate question before finishing. Do not write candidates without approval.
- **Lessons** — if the user corrected you, repeated an instruction, or supplied access info (or you found a non-obvious access path) this session: load the `lessons-learned` skill and ask the one batched proposal question before finishing.

---

## Reference Files

| File | When to Consult |
|------|-----------------|
| `.agents/RULES.md` | Hard and soft constraints — check before any code, GitHub, or release change |
| `.agents/CODE_STYLE.md` | TypeScript/Bun style, contracts, TUI/worker/KDL rules, testing filter, and authority |
| `.agents/COMMANDS.md` | CLI commands for install, check, lint, format, test, codegen, and release |
| `.agents/REQUIREMENTS.md` | Runtime versions, workspace dependencies, and dev tooling |
| `.agents/REFERENCE.md` | Bun-over-Node tables, KDL strata, Rust build profiles, changelog & release details |
| `docs/itcups-maintenance.md` | ITCups fork branch ownership, migration inventory, AI-Agents boundary, and probes |

---

## Skills

| Skill | When to use | Project settings |
|-------|-------------|------------------|
| changelog | Before finishing any user-visible or behavior-changing edit | Per-package `packages/*/CHANGELOG.md` under `## [Unreleased]`; never edit released sections; `bun run release` runs `fix-changelogs`; version sources: `package.json` catalog & `Cargo.toml` |
| readme-maintenance | Change affects install/setup/usage/operation | Root `README.md` (and `docs/itcups-maintenance.md` for fork-specific behavior) |
| agent-plans | Asked to plan before implementing, or pointed at a plan | Plans dir: `docs/plans/` |
| project-audit | Explicitly asked to audit open plans, investigations, backlog, or the whole project | Audits dir: `docs/audits/` |
| project-autonomy | Explicitly requested assessment/preparation; recommend when Diagnostic readiness applies, never auto-activate | Audits dir: `docs/audits/`; owner selects practical evaluation areas |
| project-capabilities | Capability queries or relevant supported-behavior changes; explicit initialization/reconciliation | Catalog: `docs/capabilities/` |
| investigation-docs | Investigating a non-trivial problem; a problem looks familiar or resurfaces | Investigations dir: `docs/investigations/` |
| lessons-learned | Session start; user corrects you / repeats an instruction / supplies access info; before contacting a device/API/host | Lessons: `.agents/lessons/`. Targets: `docs/targets/` |
| backlog | End of a task that left placeholders/stubs/out-of-scope needs; user says "later"/"add to backlog"; asked what is still needed | Backlog: `docs/backlog/` |
| live-system-safety | Before touching any live/remote system, GitHub PR/issue mutation, or release publish | Origin: `ITCups/oh-my-pi`; upstream: `can1357/oh-my-pi`; Project Hub Release Store via `scripts/publish_hub_release.py` |
| typescript-advanced-types | Complex TypeScript type-level logic or utility types | Strict TS (`bun run check:ts`); no `any`, no `ReturnType<>` |
| grill-me | Stress-testing a design or plan before coding | — |
