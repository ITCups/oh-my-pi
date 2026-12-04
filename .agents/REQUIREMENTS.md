# Requirements

## Runtime

- **Bun** `>= 1.4.4` (declared in root `package.json` `packageManager`)
- **Rust** `nightly-2026-11-08` (edition `2024`, MSRV `1.101`; declared in `rust-toolchain.toml` and `Cargo.toml`)
- **Python 3** (used by `scripts/publish_hub_release.py`, `scripts/session-stats/`, `sdk/python/omp-rpc`, and `python/robomp`)

## Core Dependencies

- Workspace packages under `packages/*` pinned at `18.19.0` (see root `package.json` `workspaces.catalog`)
- Rust workspace crates under `crates/pi-*` and vendored patches under `crates/vendor/*` (see root `Cargo.toml`)
- `@napi-rs/cli` (`3.7.2`) for native addon builds; platform native addon `@oh-my-pi/pi-natives-<platform>`

## Dev Tooling

- `oxlint` and `oxfmt` (TypeScript/JS linting and formatting; configured in `.oxlintrc.json` and `.oxfmtrc.json`)
- `typescript` (`7.0.2`, via workspace `check:types` scripts; always run via `bun run check`, never `tsc` directly)
- `cargo-nextest` (`.config/nextest.toml`), `rustfmt`, `clippy`, and `rust-analyzer` (for Rust checks/tests)
- `ruff` and `pytest` (for Python packages under `python/` and `sdk/python/`)
