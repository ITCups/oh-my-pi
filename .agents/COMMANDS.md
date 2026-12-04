# Commands

| Command | Purpose |
|---------|---------|
| `bun install --frozen-lockfile --ignore-scripts` | Install pinned workspace dependencies without lifecycle scripts |
| `bun run check` | Run TS lint/format/type checks and Rust checks (Rust runs when Rust files changed; set `OMP_FORCE_RUST_TASKS=1` to force) |
| `bun run check:ts` | Run `oxlint`, `oxfmt --check`, and package typechecks |
| `bun run lint` | Lint TypeScript and Rust (`lint:ts` + `lint:rs`) |
| `bun run fmt` | Auto-format TypeScript and Rust (`fmt:ts` + `fmt:rs`) |
| `bun run fix` | Auto-fix lint and formatting across TS and Rust |
| `bun run test` | Run local TypeScript test suite (`bun scripts/ci-test-ts.ts local`) |
| `bun test <path>` | Run specific TypeScript test file(s) |
| `bun run test:rs` | Run Rust tests (`cargo nextest run` + `cargo test --doc`; never run `cargo test` directly) |
| `bun run ci:test:smoke` | Run CLI and worker smoke probe (`--version`, `--help`, `stats --help`, `--smoke-test`) |
| `bun run dev` | Run `coding-agent` CLI from source |
| `bun run build` | Build all workspace packages |
| `bun run build:native` | Build native Rust addon (`packages/natives`) |
| `bun run gen:compat` | Compile KDL rules into `packages/catalog/src/compat/rules.json` |
| `bun run gen:models` | Regenerate `packages/catalog/src/models.json` |
| `bun run release` | Run upstream release script (version bump, changelog finalization, commit, tag, publish) |
| `python3 scripts/publish_hub_release.py --artifact <build-path> --dry-run` | Stage fork binary release for Project Hub (drop `--dry-run` to publish) |
| `bun packages/coding-agent/src/cli.ts --capabilities` | Print coding-agent CLI capabilities (fork verification) |
