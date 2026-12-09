# Investigation: Hub installation blocked by Antigravity capability

- **Started:** 2026-12-09 · **Last updated:** 2026-12-09
- **Status:** open; integration prepared, deployment pending
- **Symptom:** AI-Agents 1.11.0 refuses published OMP 19.4.9 when the saved managed route includes `antigravity_cli`.
- **Affected target:** itcupsws only.
- **Access:** Local task worktree; existing authenticated Project Hub CLI and Git origin credentials. No credential values recorded.
- **Invasiveness agreed:** Integrate the existing fix, focused tests and `bun run check:ts`, independent completion review, normal main push, Bun-only Windows build and Hub-only installation. Preserve accounts, proxy, profiles, recovery journals and running sessions.

## Findings

- AI-Agents `2e6e1536` requires `antigravity-cli-scoped-proxy-v1` before preserving an active managed Antigravity CLI route. Removing the guard would permit an incompatible runtime replacement.
- OMP `cdaf222b5c` implements scoped CLI transport, download/credential routing and the capability advertisement. It was based on `8851dd71ff`, while published `9a42879286` does not contain it.
- Local main held the fix but diverged from origin/main (1 local / 1,916 remote commits). A dedicated worktree from local HEAD merged origin/main without conflicts; no history rewriting is needed.
- Hub confirms 19.4.9 Windows SHA-256 `aec8c2238988d35d661c6748eb77b9f8453ad3b8610ed64830ffa2fc22f026ee`. Changed same-version publication is forbidden. Owner explicitly approved corrected Windows release **19.4.10**, replacing the original installed-version requirement.
- The feature changes no Rust source. Reuse the published-source Windows addon only after confirming native-source identity, copying it into the task worktree, and applying the supported post-link version stamp. Do not mutate another worktree's addon.

## Verification and rollout
- Initial integrated verification: all 27 focused provider tests passed. `check:ts` exposed two errors indexing Node's union-typed `RequestOptions.headers`; retain one inferred string-header record shared with the request options instead. This removes a redundant copy and preserves routing semantics. Final checks follow this correction.

Pending: focused provider tests, TypeScript checks, independent completion validation, committed integration, normal push, standalone binary capability/version probes, guarded Hub publication, fetched-installer preview/apply and installed probes.

## Changes made on live systems

None yet. Existing installation and running sessions remain unchanged.

Before installation, retain configuration hashes and the installer's recovery manifest. Record exact changed destinations and undo procedure from that manifest before apply. Do not restart sessions. Hub publication is additive at 19.4.10; keep 19.4.9 available (`--no-prune`).

## Related evidence

- [Offline scoped-proxy investigation]([RESOLVED]_2026-12-09_antigravity-dummy-acp-timeout--scoped-proxy.md).
- Runtime implementation: `packages/ai/src/providers/antigravity-cli/proxy.ts`.
- Production transport acceptance: `packages/ai/test/antigravity-cli-proxy-integration.test.ts`.
