# Requirements

## Runtime

- Bun `>=1.4.4`, as declared by root `package.json`.
- Workspace dependencies and the native addon are required before the source CLI starts; `bun setup` prepares both (root README, Development).
- Rust toolchain `nightly-2026-11-08`, with rustfmt, clippy and rust-analyzer, pinned by `rust-toolchain.toml`.

## Core Dependencies

- Bun workspace packages are declared in root `package.json`; package manifests own their direct dependencies.
- `packages/natives/` and `crates/natives/` provide the Rust/N-API addon. Do not mix an older installed native addon into a newer source checkout.
- `bun.lock` records resolved dependencies; generated catalog data follows `.agents/RULES.md`.

## Dev Tooling

- TypeScript, oxlint and oxfmt are workspace dev dependencies; use the project check/lint/format entrypoints.
- Rust profiles and native toolchain constraints are preserved in `.agents/CODE_STYLE.md`, `Cargo.toml` and `.cargo/config.toml`.
- Git worktrees isolate task branches; Project Hub locates the owner fork (`phub path oh-my-pi`) and the canonical template (`phub path ai-agents`).
