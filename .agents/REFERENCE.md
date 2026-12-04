# Reference

## Bun Over Node Quick Reference

| Operation | Use | Not |
|-----------|-----|-----|
| File read/write | `Bun.file()`, `Bun.write()` | `readFileSync`, `writeFileSync` |
| Spawn process | `` $`cmd` ``, `Bun.spawn()` | `child_process` |
| Sleep | `Bun.sleep(ms)` | `setTimeout` promise |
| Binary lookup | `$which("git")` from `@oh-my-pi/pi-utils` | `spawnSync(["which", "git"])` |
| HTTP server | `Bun.serve()` | `http.createServer()` |
| SQLite | `bun:sqlite` | `better-sqlite3` |
| Hashing | `Bun.hash()`, `Bun.password.*`, WebCrypto | `node:crypto` |
| Path resolution | `import.meta.dir`, `import.meta.path` | `fileURLToPath` dance |
| JSON5 | `Bun.JSON5.parse()` / `.stringify()` | `json5` package |
| JSONL | `Bun.JSONL.parse()` / `.parseChunk()` | `text.split("\n").map(JSON.parse)` |
| String width | `Bun.stringWidth(text, { countAnsiEscapeCodes?: false })` | `get-east-asian-width`, custom |
| Text wrapping | `Bun.wrapAnsi(text, width, { wordWrap, hard, trim })` | custom ANSI-aware wrappers |

## Model/Provider Policy (KDL) & Generated Files

Ownership strata under `packages/catalog/src/compat/rules/` (see `packages/catalog/src/compat/rules/README.md`):

- `taxonomy/*.kdl` — identity: class membership, families, revision extraction, reviewed overrides, suffix collapse.
- `classes/*.kdl` — model-lineage truths (behavior inherent to a model line, on any host).
- `providers/*.kdl` — deployment contracts (behavior a host imposes), plus documented exact-id residue.
- `runtime/behavior.kdl` — heuristics outside exact model lookup (`api-routes`, `model-limits`, `exclude-models`, `pricing-peer`, hosted defaults).

Source locations for generated catalog outputs (`models.json`, `rules.json`):

- **Model/provider policy** → `packages/catalog/src/compat/rules/` (regen: `bun run gen:compat`)
- **Provider catalog entries** → `CATALOG_PROVIDERS` in `packages/catalog/src/provider-models/descriptors.ts`
- **Discovery/request plumbing** → mappers in `packages/catalog/src/provider-models/openai-compat.ts`
- **Generator wiring** → `packages/catalog/scripts/generate-models.ts` (regen: `bun run gen:models`)

## Rust Build Profiles

Profiles live in root `Cargo.toml`; `.cargo/config.toml` holds settings `Cargo.toml` cannot express (no local `~/.cargo/config.toml` required).

| Profile | Use |
|---------|-----|
| `dev` | Default. Line tables for workspace crates, no debuginfo for deps, deps at `opt-level = 2`. |
| `release` | Shipping build: fat LTO, 1 codegen unit, stripped. |
| `local` | Fast local release iteration: thin LTO, 16 codegen units, incremental. |
| `profiling` | `release` codegen with symbols kept, for `perf`/`samply`/Instruments. |
| `ci` | Thin LTO, no debuginfo, stripped. |

- **Debuginfo:** Never set `split-debuginfo = "off"` on a profile that has debuginfo (Mach-O backtraces silently lose `file:line`; `ci` may use `"off"` only because `debug = false`).
- **Metadata:** `embed-metadata = false` in `.cargo/config.toml` keeps crate metadata in `.rmeta` (196 MB → 130 MB); keep its spelling synced with `rust-toolchain.toml`.
- **Rejected optimizations (measured):** `sccache` (slower on incremental/bin/proc-macro crates), `mold` (ELF-only, no Mach-O), `panic = "abort"` on `dev` (Cargo ignores `panic` for test profile, building dep graph twice: 131 MB → 214 MB).

## Changelog & Releasing

- **Location:** `packages/*/CHANGELOG.md` (per package), under `## [Unreleased]`.
- **Section order:** `### Breaking Changes` (first if present), `### Added`, `### Changed`, `### Fixed`, `### Removed`.
- **Attribution:**
  - Internal (from issues): `Fixed foo bar ([#123](https://github.com/can1357/oh-my-pi/issues/123))`
  - External contributions: `Added feature X ([#456](https://github.com/can1357/oh-my-pi/pull/456) by [@username](https://github.com/username))`
- **Upstream release:** Ensure all changes are in each affected package's `[Unreleased]` section, then run `bun run release` (bumps versions, finalizes changelogs, commits, tags, publishes, and adds new `[Unreleased]` sections).
- **ITCups fork binary release:** Run `python3 scripts/publish_hub_release.py --artifact <build-path>` (see `docs/itcups-maintenance.md`).

## Nested Subprojects

- `python/robomp/AGENTS.md` — authoritative guidelines for the self-hosted `roboomp` GitHub triage bot (FastAPI + SQLite + Docker + `omp --mode rpc`).
