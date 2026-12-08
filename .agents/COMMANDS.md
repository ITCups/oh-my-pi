# Commands

Run from the task worktree root. These commands are source-backed, not all exercised
by the guidance reconciliation.

| Command | Purpose |
|---|---|
| `bun setup` | Install workspace dependencies and build the native addon |
| `bun run dev` | Run the coding-agent source CLI |
| `bun check` | Required project checks; never substitute tsc/npx tsc |
| `bun run lint` | TypeScript and Rust lint entrypoints |
| `bun run fmt` | Project formatting entrypoints |
| `bun run test` | Local project test orchestration |
| `bun test packages/coding-agent/test/<file>.test.ts` | Focused coding-agent regression checks |
| `bun run test:rs` | Rust nextest and doctests; never invoke cargo test directly |
| `bun run build:native` | Rebuild native bindings after native-source changes |
| `bun run gen:compat` | Regenerate committed compatibility rules from KDL |
| `bun run gen:models` | Regenerate the bundled provider model catalog |
| `bun packages/coding-agent/src/cli.ts --smoke-test` | Worker/subprocess shipping contract probe |
| `python3 scripts/publish_hub_release.py --artifact <build-path> --dry-run` | Stage fork binary release for Project Hub (drop `--dry-run` to publish) |
| `bun run release` | Authorized release only; see release rules below |

## Changelog

Location: `packages/*/CHANGELOG.md` (per package).

**Format** — sections under `## [Unreleased]`:

- `### Breaking Changes` (first if present)
- `### Added`
- `### Changed`
- `### Fixed`
- `### Removed`

**Rules:**

- New entries always go under `## [Unreleased]`.
- Entries are one line, brief, and user-facing: lead with what the user will see or can now do. Root-cause narration and implementation detail belong in the commit/PR, not the changelog.
- Never modify already-released sections (e.g., `## [0.12.2]`) — they are immutable.
- Don't flag changelog section order or formatting in reviews or PRs — `bun run release` runs `fix-changelogs` which normalizes everything automatically.

**Attribution:**

- Internal (from issues): `Fixed foo bar ([#123](https://github.com/can1357/oh-my-pi/issues/123))`.
- External contributions: `Added feature X ([#456](https://github.com/can1357/oh-my-pi/pull/456) by [@username](https://github.com/username))`.

## Releasing

1. Ensure all changes since last release are in each affected package's `[Unreleased]` section.
2. Run `bun run release`.

The script handles version bump, CHANGELOG finalization, commit, tag, publish, and adding new `[Unreleased]` sections.
