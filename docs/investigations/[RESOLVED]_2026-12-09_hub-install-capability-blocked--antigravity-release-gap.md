# Investigation: Hub installation blocked by Antigravity capability

- **Started:** 2026-12-09 · **Last updated:** 2026-12-09
- **Status:** resolved; corrected Hub release installed and verified on itcupsws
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
- First fetched-installer preview refused the already-reconciled ComfyUI skill because its ownership receipt still held SHA-256 `1f2c408986124f75a98714ce1170f755c97de921301643d04453d82271b73ea8`. The installed skill, fetched 1.11.0 bundle, `53275476` and `2e6e1536` all match `78e1fce0a5a4236f84bd7f7ac87acf56a536aa7df2e26a5ba15c441cd38f8716`. Reconcile only that proven-canonical receipt entry; never replace the skill.
- The next preview found unreceipted `comfyui/references/pipelines.md`; installed and fetched bytes also match exactly (SHA-256 `5e3e4dc5ab785eb5b94147efa5c87e22a995c204b071812d6a13de98bf23bb50`). A full installed-versus-fetched receipt inspection found no other discrepancy. Add that canonical entry to the same backed-up receipt; no skill content changes.

## Verification and rollout
- Initial integrated verification: all 27 focused provider tests passed. `check:ts` exposed two errors indexing Node's union-typed `RequestOptions.headers`; retain one inferred string-header record shared with the request options instead. This removes a redundant copy and preserves routing semantics. Final checks follow this correction.

Final source verification: 27 provider tests passed, 80 assertions; `bun run check:ts` passed with five unrelated warnings. Independent `completion_validator` passed after preserving the CLI's executable mode100755. Integration/release commit `da8d840a1c` was pushed normally to main. Bun-only Windows build succeeded; binary reports `omp/19.4.10` and all seven advertised capabilities, including the scoped proxy.

Hub publication succeeded for Windows 19.4.10 at `da8d840a1c`; archive SHA-256 `c7bfabf3e102ab420aa3605e19223cc9406b71868279f01eb88ba422dc840ce3`. All previous release artifacts were retained. Linux remains 19.4.9, outside the authorized rollout.

The fetched AI-Agents 1.11.0 installer applied successfully through `--from-hub --tracker --apply`. The fresh PowerShell managed `omp` function reports `omp/19.4.10` and the required scoped-proxy/native-v2 capabilities. Installer doctor passed. A final literal `--from-hub --tracker --preview` reports zero file changes, zero skill copies and zero terminal changes, with the daemon running.

Preservation verification: all four credential records and the agent profile configuration are byte-for-byte unchanged; proxies, Antigravity configuration and profile directories match the checkpoint. All 57 prior-manifest/model/ComfyUI hashes match. All eight baseline runtime PIDs retain their creation identity and executable path; no session was restarted. Live provider inference/entitlement was not exercised.

| Target | Fix installed | Verified | Date |
|---|---|---|---|
| itcupsws | Hub Windows 19.4.10 | Managed version/capabilities, doctor, clean repeat preview and preservation checks passed | 2026-12-09 |

## Changes made on live systems

Before the receipt repair, copied `~/.omp/ai-agents/skill-ownership.json` to `%LOCALAPPDATA%/Temp/omp-hub-19-4-10-01a25834/skill-ownership.before.json`. Change only `comfyui/SKILL.md`'s receipt digest from `1f2c...71b73ea8` to `78e1...d38f8716`; skill bytes remain unchanged. Undo before any subsequent installer apply: copy that saved receipt back to its original path. After installation, use the installer recovery manifest first, then restore this saved receipt if rolling back the whole task.

Before installation, retain configuration hashes and the installer's recovery manifest. Record exact changed destinations and undo procedure from that manifest before apply. Do not restart sessions. Hub publication is additive at 19.4.10; keep 19.4.9 available (`--no-prune`).

Pre-apply checkpoint: `%LOCALAPPDATA%/Temp/omp-hub-19-4-10-01a25834/checkpoint/` contains routes/config/ownership copies, a consistent read-only SQLite account backup, four account identity hashes, eight runtime process identities and 57 prior-manifest/model/ComfyUI hashes. `terminal-shell-recovery.json` records 16 terminal/shell destinations with before-file copies, plus the previous SessionLauncher HKCU Run value. The existing daemon is running; dependency installation is not needed. Windows terminal setup leaves a responsive daemon running rather than restarting it.

The complete fetched-installer preview plans 12 managed file changes, one canonical look-page skill refresh and terminal source/allowlist/shim updates. Routes retain proxies and profile directories. Shell updates are confined to managed blocks. Undo managed changes with the fetched bundle's `oh-my-pi/install.py --restore <printed-manifest> --apply`; undo terminal/shell provisioning by copying the checkpoint's before-files to their recorded paths and restoring its recorded HKCU Run value (remove only newly created task-owned destinations). Do not restart sessions during apply or verification.

The literal `--from-hub --tracker --preview` reports DEFERRED for upgrades even when the binary has been prepared. A complete preview therefore uses the same fetched installer with explicit `--omp-binary` pointing only to the SHA-256-verified Hub cache; these flags are mutually exclusive. Apply retains the requested `--from-hub --tracker --apply`, selecting that identical published binary. No development checkout is used for installation.

## Related evidence

- [Offline scoped-proxy investigation]([RESOLVED]_2026-12-09_antigravity-dummy-acp-timeout--scoped-proxy.md).
- Runtime implementation: `packages/ai/src/providers/antigravity-cli/proxy.ts`.
- Production transport acceptance: `packages/ai/test/antigravity-cli-proxy-integration.test.ts`.

## Recovery and review receipts

- Applied recovery manifest: `~/.omp/ai-agents/backups/45969b43e9e94b8285c0dbf1cbb61619/manifest.json`.
- Run the fetched bundle's `oh-my-pi/install.py --restore` against that manifest with `--apply` to undo managed installation changes. Terminal/shell recovery and pre-reconciliation receipt locations are recorded above; retain them for a whole-task rollback.
- Capability and scoped routing user documentation was integrated in `packages/ai/README.md`; user-facing entries are in `packages/ai/CHANGELOG.md` and `packages/coding-agent/CHANGELOG.md`.
- Independent reviewer `ScopedProxyAcceptance` passed bounded source acceptance. Native helper registration was unavailable (source/identity/scope errors); no native snapshot audit is claimed.
- GitHub branch-protection inspection was unavailable because the CLI required `GH_TOKEN`; the normal push succeeded without force or history replacement.
