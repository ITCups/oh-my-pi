# Code Style

## General

- **No `any`** — avoid `any` unless absolutely necessary.
- **No `ReturnType<>`** — always use the actual type name.
- **Top-level imports only** — never use inline imports (`await import()`, `import("pkg").Type` in type positions, or dynamic type imports). Check `node_modules` for external API types instead of guessing.
- **Barrel exports** — prefer `export * from "./module"` over named re-exports (including `export type { ... } from`). In pure `index.ts` barrels, use star re-exports even for single-specifier cases; if stars create ambiguity, remove the redundant export path rather than keeping duplicates.
- **Class privacy** — use ES `#private` fields and leave externally accessible members bare; no `private`/`protected`/`public` keywords on fields or methods except TypeScript constructor parameter properties (e.g. `constructor(private readonly session: ToolSession)`).
- **Promises** — use `Promise.withResolvers()` instead of `new Promise((resolve, reject) => ...)`.
- **Prompts** — never build prompts in code (no inline strings, template literals, or concatenation). Store prompts in static `.md` files, use Handlebars for dynamic content, and import via `import content from "./prompt.md" with { type: "text" }` (not `readFile`).
- **Judge questions** — store one JSON file per feature (`src/prompts/judge/<feature>.json`) mapping question ids to `{ instructions, criteria? }`; load with `judgeQuestions(file)` from `@oh-my-pi/pi-ai` and render Handlebars instructions with `renderQuestion(question, context)`. `criteria` determines kind: list of levels → score, omitted or `true`/`false` keys → yes/no, other labels → choice (`{}` when caller supplies labels).
- **Node module imports** — always use namespace imports (`import * as fs from "node:fs/promises"`, `import * as path from "node:path"`, `import * as os from "node:os"`). Use `node:fs/promises` for async-only files; if both sync and async are needed, import `node:fs` and use `fs.promises.*` for async.
- **Bun File I/O & anti-patterns** — prefer `Bun.file()` / `Bun.write()` (auto-creates parent dirs); use `node:fs/promises` for directory ops (`mkdir`, `rm`, `readdir`). Avoid sync I/O in async flows, redundant `mkdir` before `Bun.write`, `exists()` + read races (use try/catch with `isEnoent` from `@oh-my-pi/pi-utils`), multiple `Bun.file(path)` handles for the same path, and `Buffer.from(await Bun.file(x).arrayBuffer())` (use `await fs.readFile(path)`).
- **Process execution & streams** — prefer Bun Shell (`` $`cmd` `` with `.quiet()`, `.nothrow()`, `.text()`, `.cwd()`) for simple commands; use `Bun.spawn`/`Bun.spawnSync` only for long-running processes, streaming stdio, or signal/lifecycle control (cast `pipe` streams as `ReadableStream<Uint8Array>`). Prefer centralized `readStream` / `readLines` from `./utils/stream`; use manual reader loops only for SSE/JSON-RPC protocols.

## Contract

- **Catalog imports** — import catalog values from `@oh-my-pi/pi-catalog/<module>`, never via `@oh-my-pi/pi-ai` (type-only imports of model/effort types from `@oh-my-pi/pi-ai` are allowed).
- **KDL model/provider policy** — discovery mappers map authoritative upstream fields as reported and seed neutral values only for fields upstream omits/misreports that KDL owns via a correction axis (`input-modalities`, `cost-patch`, `limits-patch`, `context-window-floor`, thinking axes). Assert rule-owned corrections via `buildModel`; raw discovery specs test parsing/normalization. Exact-id residue rules require a comment; equal-rank overlaps (`AmbiguousOverlapError`) are fixed with `priority=` in KDL.
- **Worker re-entry** — `cli.ts` calls `declareWorkerHostEntry()` and dispatches `__omp_worker_*` argv selectors before loading the command registry. Spawn sites branch on `workerHostEntry()` (re-entering `Bun.main` with argv selector) with a direct-module `new URL("./<worker>.ts", import.meta.url).href` fallback for tests/SDK.
- **Logging** — shared/runtime code uses `logger` from `@oh-my-pi/pi-utils` (logs to `~/.omp/logs/omp.YYYY-MM-DD.log`, or temp dir under `bun test`) or an explicit output sink; never `console.*` while TUI/RPC/SDK/workers may be active.
- **TUI sanitization & streaming previews** — apply `replaceTabs()`, `truncateToWidth()`/`ui.truncate()` + `TRUNCATE_LENGTHS`, `shortenPath()`, and `PREVIEW_LIMITS` on all render paths; never spread provider-parsed `arguments` next to raw `__partialJson` (use `decodeStreamedToolArgs` / `ToolArgsRevealController`).

## Testing

- **Observable contract required** — every new test must defend one concrete, externally observable contract (behavior, output shape, state transition, error mapping, or regression-prone parsing boundary) and name the consumer-visible failure mode. If you cannot name it, do not add the test.
- **Good tests** — transformations (computed output, not echoed), distinct branches/boundaries/state transitions, exact bytes/shape for external wire/parser/persisted contracts, precedence or negative contracts preventing documented leaks/downgrades/400s, and regressions triggering the real prior failure path.
- **Bad tests (banned)** — static echoes of fixtures/constants, success passthroughs (`fn(x) === x`), wording/default boilerplate checks without a consumer contract, duplicate parameterized rows covering the same path, and placeholder/tautology assertions (`expect(true).toBe(true)`, bare `not.toThrow()`, non-empty string or length-grew checks).
- **Exceptions** — exact metadata/identity/ordering/`undefined` may remain only when a downstream consumer depends on it with branch/precedence/negative/wire/regression evidence; cyclic/large inputs must assert bounded output, surfaced error, or state change (not bare `not.toThrow()`).
- **No source-grepping** — never read `.ts`/`.rs`/build script source and assert on its text (`toContain`, `toMatch`, etc.). Test observable behavior, use runtime smoke probes for out-of-process wiring, and enforce structural invariants via type tests or oxlint rules (asserting on files written by the code under test is fine).
- **Full-suite safety** — tests must not poison later files. Avoid file-wide mutations of `Bun.*`, `process.platform`, `process.env`, or `Bun.env`; use per-test `vi.spyOn(...)` with `vi.restoreAllMocks()` in `afterEach`. Never use `mock.module()`.
- **Level & focus** — prefer contract-level tests over internal wiring; drop narrower mocked unit tests duplicated by integration tests; prefer one test per lifecycle invariant/transition; trigger real failure paths for error tests; use type checks for compile-time guarantees; keep smoke tests focused on failure modes narrower tests miss.

## Authority

- **Static checks & formatting** — `bun run check` (`oxlint`, `oxfmt`, workspace typechecks, and Rust checks) is the authority on TypeScript/Rust style and typing.
- **Tests** — `bun run test` / `bun test <path>` and `bun run test:rs` (`cargo nextest run` + `cargo test --doc`) are the authority on runtime correctness.
- **Model/provider catalog** — KDL rules under `packages/catalog/src/compat/rules/` and descriptors/mappers under `packages/catalog/src/provider-models/` are the authority; `rules.json` and `models.json` are generated outputs.
- **Agent guidance** — root `AGENTS.md` and `.agents/` are the authority for this repository (with `python/robomp/AGENTS.md` scoped to `python/robomp/`).
