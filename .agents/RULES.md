# Rules

## Must

- Confirm with the user before changing `AGENTS.md` or any `.agents/` file — per the "Evolving Document" note at the top of `AGENTS.md`, these files evolve deliberately alongside the project, not silently as a side effect of unrelated work.
- Load `live-system-safety` before touching any live or remote system, GitHub PR/issue, or release target — prevents accidental external mutations or broken releases.
- Publish verified fork binaries on `itcups/18.19.0` to Project Hub's Release Store via `python3 scripts/publish_hub_release.py --artifact <build-path>` (use `--dry-run` to stage locally) — enforces Git upstream sync, monotonic `X.Y.Z` version guards, and `--git-commit` provenance.
- Show the target and proposed text and obtain user confirmation before posting a GitHub comment or creating an issue (an explicit instruction to post supplied text to a specified target already counts as confirmation) — prevents unauthorized public/remote GitHub actions.
- When authorized to resolve PR review feedback, verify the fix, obtain approval for a factual reply citing the change and verification, and post it in the existing thread before resolving (never resolve if unapproved or posting fails); a request to address feedback permits drafting replies only, and permission to work on a PR does not authorize unrelated comments or issues.
- When authorized to create or edit a contributor-submitted PR, read `CONTRIBUTING.md` and `.github/PULL_REQUEST_TEMPLATE.md` first, preserve template sections and checklist, obtain at least one contributor-written sentence explaining what changed and why (never fabricate a substitute), follow changelog attribution rules, and read back the published PR description checking only verified items (RoboOMP-managed PRs follow `python/robomp/src/prompts/system_append.md` instead).
- Put all model- and provider-conditional policy in the KDL rule tree (`packages/catalog/src/compat/rules/`), regenerate with `bun run gen:compat`, and commit `rules.json` alongside `.kdl` changes — keeps policy declarative and prevents drift.
- Regenerate generated catalog files via `bun run gen:compat` and/or `bun run gen:models`, commit them alongside source changes, and add regression tests against the rule/descriptor/mapper rather than the bundled JSON — ensures tests survive upstream metadata shifts.
- Search for existing central utilities (`packages/coding-agent/src/utils/`, `@oh-my-pi/pi-utils`, `@oh-my-pi/pi-tui`, domain modules) before implementing a helper, and extend central helpers instead of forking them; use `@oh-my-pi/pi-natives/vcs` and `src/utils/active-repo-context.ts` for git/jj — preserves timeouts, output caps, lock avoidance, and sanitization.
- Sanitize all text displayed in tool renderers (`replaceTabs()`, `truncateToWidth()`/`ui.truncate()` with `TRUNCATE_LENGTHS`, `shortenPath()`, `PREVIEW_LIMITS`) across every render path (success output, error messages embedding file content, diffs, streaming previews) — raw output breaks terminal layout and leaks home paths.
- Route streamed tool-call argument previews through `decodeStreamedToolArgs` / `ToolArgsRevealController` (`modes/controllers/tool-args-reveal.ts`) on both live events and transcript rebuilds; for bash previews, preserve preview-only fields (e.g. `__partialJson`) through `event-controller.ts`, `ui-helpers.ts`, and `tool-execution.ts`, keep `ToolExecutionComponent.#buildRenderContext()` working before a result exists, and verify both live and rebuilt paths.
- Re-enter the CLI entrypoint for worker scripts (`declareWorkerHostEntry()`, `workerHostEntry()`, hidden `__omp_worker_*` argv selectors in `cli.ts`, direct-module fallback for tests/SDK) and validate new workers with `omp --smoke-test` — prevents broken workers in compiled binaries and bundles.
- Use `bun check` for TypeScript checks and `bun run test:rs` for Rust tests — `test:rs` runs `cargo nextest run` plus `cargo test --doc`.
- Format maintainer PR merge commits as `Merge PR #<number>: <conventional PR subject> (@<author>)`.
- Put new changelog entries under `## [Unreleased]` in the affected `packages/*/CHANGELOG.md` as brief one-line user-facing items with required issue/PR attribution.

## Must Not

- Must not write absolute workspace paths into committed files — name this project's files relative to its root and reference sibling projects by repo name or `phub path <slug>`, because projects move between folders and machines.
- Must not bypass monotonic version conflict (`HTTP 409`) guards when publishing to Project Hub.
- Must not force-push or replace the upstream branch, and must not develop native fork fixes in npm installations, AI-Agents patch helpers, `.venv` snapshots, or private runtime copies — keep authoritative native fixes in this fork.
- Must not edit `packages/catalog/src/models.json` or `packages/catalog/src/compat/rules.json` directly — hand-edits are overwritten on the next regeneration.
- Must not hard-code model- or provider-conditional policy in TypeScript (no `id.includes("claude")`, model-name regexes, or per-model lookup tables) — branch only through `classifyModel()` structured facts or KDL axes.
- Must not use `console.log`/`error`/`warn` in code that may run while TUI, RPC, SDK, workers, or background runtimes are active — use `logger` from `@oh-my-pi/pi-utils` (standalone CLI commands that exit without entering TUI are the only semantic exception).
- Must not use `tsc`/`npx tsc` or run `cargo test` directly for Rust tests — use `bun check` and `bun run test:rs`.
- Must not set `split-debuginfo = "off"` on a Rust build profile that has debuginfo — Mach-O backtraces silently lose `file:line`.
- Must not use `mock.module()` in tests (mutates global Bun module registry and leaks across files) and must not write source-grep tests that scan `.ts`/`.rs`/build script text instead of asserting observable behavior.
- Must not modify already-released sections in `packages/*/CHANGELOG.md` — released sections are immutable.
- Must not spawn shell commands for operations with proper Bun/Node APIs (e.g. use `mkdirSync` instead of `Bun.spawnSync(["mkdir", "-p", ...])`) and must not hand-spawn `git`/`jj` via `$`/`Bun.spawn` instead of `@oh-my-pi/pi-natives/vcs`.

## Prefer

- Prefer Bun APIs (`Bun.file`, `Bun.write`, `` $`cmd` ``, `Bun.sleep`, `bun:sqlite`, `Bun.hash`, `Bun.stringWidth`, `Bun.wrapAnsi`) over `node:*` equivalents where Bun covers the operation.
- Prefer importing catalog values from `@oh-my-pi/pi-catalog/<module>` (type-only imports of `Model`/`Api`/`ThinkingConfig`/`Effort` from `@oh-my-pi/pi-ai` are acceptable).
- Prefer focused package-local verification for the changed area before broader runs.
- Prefer contract-level tests and per-test `vi.spyOn(...)` with `vi.restoreAllMocks()` in `afterEach` over file-wide global mutations.

## Prefer Not

- Prefer not to add tests for tiny low-risk changes unless they protect a real contract or fix a regression-prone edge case.
- Prefer not to flag changelog section ordering or formatting in reviews or PRs — `bun run release` runs `fix-changelogs` to normalize them automatically.
