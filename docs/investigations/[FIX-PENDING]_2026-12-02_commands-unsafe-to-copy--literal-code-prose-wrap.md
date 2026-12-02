# Commands unsafe to copy from terminal Markdown

Started: 2026-12-02. Owner: NativeCommandCopy, parent session 01a23690-5065-74c5-a7a9-5e8bbf6c5b89; tracker session 01a236af-2c6e-762e-bcef-df99b90921c2.

## Symptom and scope

User reports formatted commands/code cannot be copied safely from the OMP terminal. This report is the reproduction; no demand for another user reproduction. One bounded source evidence pass will distinguish rendered decoration/wrapping from source clipboard extraction, then implement the smallest supported correction without changing actual code indentation or special-casing shell languages.

## Source identity and safety

The selected route is S:/dev/Workspace/atlas-windows-native-01a23602-v3, a deployed source snapshot without .git. Its native-control-source.json identifies revision 3e4d7fea0a59e0d7c451d291110aa5e667ab4374. That revision is present on owner fork branch atlas/windows-native-01a23602; owner origin is git@github.com:ITCups/oh-my-pi.git. Registered fork main remains at 57263720 and is not upgraded. Changes are isolated in .worktrees/command-copy-01a23690 on fix/command-copy-01a23690, based on the selected revision. Tracker reported no live sessions/locks in the fork before creating it. No launch route or installed source is to be modified.

## Evidence ledger

Approach/assumption | experiment + source identity | predicted distinction | result + receipt | evidence class + learning | unmet acceptance | disposition
--- | --- | --- | --- | --- | --- | ---
Rendering vs source extraction | One source trace at 3e4d7fea through assistant-message, Markdown, copy-selector and copy-targets | Decoration is already disabled, source payload is separate, but the prose wrapper drops spaces | assistant-message.ts:1510 already passes indent zero; markdown.ts:3771,4390,4657 still use prose wrapping; crates/pi-natives/src/text.rs:1407,1411,1431 trim/drop boundary whitespace; copy-targets.ts:47 and copy-selector.ts:1057 forward token source | Static causal evidence: a narrow quoted string containing repeated spaces is corrupted in rendered rows even though its source-copy payload is independent | Runtime regression and actual terminal clipboard proof | Extend central wrapping helper for literal code only; no language special cases
Source-copy exactness assumption falsified | Parent focused regressions, log Saved/WorktreeCleanup/native-copy-tests.log in parent project | Raw tabs should survive code extraction and selector pick | Parent observed 226 pass, 2 fail: tabs expanded to 4/8 spaces; ASCII wrapping regression passed | Consumer-path regression evidence: forwarding code.text is not proof of original bytes; investigate upstream lexer normalization, not test weakening | Raw-tab source copy and quote-nested code targets | Reassess lexer boundary; preserve Markdown grammar, expose nested code while retaining quote target

## Fix

- `packages/tui/src/utils.ts:199`: add opt-in whitespace-preserving hard wrapping using Bun.wrapAnsi with hard true, wordWrap false, trim false. Default native prose wrapping is unchanged.
- `packages/tui/src/components/markdown.ts:3771,4390,4657`: use that option for literal code in top-level, quote and list wrapping. Existing suppression of decorative body prefixes/margins remains intact.
- `packages/tui/test/markdown.test.ts`: regression reconstructs a highlighted narrow code row containing real indentation, repeated spaces inside a quoted string and trailing spaces, in top-level/list/quote containers.
- `packages/tui/test/copy-targets.test.ts` and `packages/coding-agent/test/modes/components/copy-selector.test.ts`: preserve exact source payload bytes (tabs, blank lines, escapes/backticks and trailing spaces), independent of a narrow preview.
- `packages/utils/src/marked/core.ts`: opt-in original-source line sidecar follows the existing lexer through list dedentation and quote-prefix removal. Fenced-code text comes from that sidecar; raw tokens, block decisions, ordinary prose and default lexer behavior still use normalized input. Partial structural tabs become only their remaining spaces; tabs wholly inside code remain tabs. Original code line endings are retained.
- `packages/tui/src/components/markdown.ts` and `packages/tui/src/overlays/copy-targets.ts`: enable source-preserving lexing for code extraction, and descend into quote tokens after retaining the quote target.
- Additional regressions cover partial-tab structural indentation, nested list/quote source copies, CRLF, and literal-code OSC 8 isolation plus wide/combined grapheme boundaries.
- Usage caveat documented in `packages/tui/README.md`; user-facing entry in `packages/tui/CHANGELOG.md` under Unreleased.

The initial source-exactness inference was disproved by the parent's tests: global normalizeSource tab expansion occurred before token forwarding. The clipboard extraction path now explicitly requests the shared lexer's source-preserving mode. Render sanitation (including tab expansion), decoration, and visual wrapping must never become clipboard source. Terminal row selection can still insert visual line breaks and depends on the terminal's selection semantics; `/copy` code-block selection is the source-preserving route. This fix does not claim arbitrary wrapped terminal selection is byte-identical.

## Verification and rollout

Parent final verification: 308 tests passed, zero failed across the four affected lexer,
Markdown, copy-target and selector files. Evidence: CryptRaider:Saved/WorktreeCleanup/native-copy-tests-final.log.
A standalone program exercised the actual Markdown renderer at widths 12, 40 and 80 and
verified quote-code extraction with tabs, CRLF and escapes; all passed. Evidence:
CryptRaider:Saved/WorktreeCleanup/native-terminal-surface-proof.log. The OS clipboard and
existing owner terminal were not modified; arbitrary terminal-selection fidelity is not proven.
Independent reviews found the quote traversal and open-fence boundaries; both were repaired
and covered by the final checks. LSP had no server; native completion registration refused
the private global-guidance input. Independent reviews were used; no native completion-audit pass is claimed.

Runtime activation is deliberately held: the other active Atlas session owns a queued
Windows managed-launch cutover and requested no launcher/route changes. Publish this fix on
the compatible owner-fork branch and hand its exact commit to that session for integration
before its final snapshot. Do not modify the current selected v3 snapshot or restart owner apps.

This child ran no tests, builds, lint, formatting, TUI launch, network/package installation, commit, push or deployed-source changes. The parent ran the first focused suite and reported 226 passes plus two source-tab regressions failing; ASCII literal wrapping passed. That is valid red-test evidence, not a fixture issue. The source-sidecar fix and added quote/Unicode/OSC 8 cases await the parent's next checks. Dependencies were prepared offline: 285 bounded directory symlinks reuse the compatible source worktree's cached third-party packages, while every workspace package maps to this isolated worktree. Resolved targets for pi-tui, pi-coding-agent and pi-natives were checked during preparation. Both worktrees' bun.lock SHA-256 is `23cb0edaa1b880e13cd8ebcda87c1ca273c05e7bdac66654994a001baffd922f`.

The parent's next focused run reported 305 passes and one failure in the partial-tab lexer test's root-array toMatchObject assertion. All source-copy, nested quote, OSC 8 and grapheme cases passed. Inspection of the actual failure receipt's code-text field established exact codepoints `[32, 32, 9, 118, 97, 108, 117, 101, 9, 32]`, identical to the expected two spaces, tab, value, tab, space. The reported diff contained only extra fields. Corrected both new root TokensList assertions to use spread arrays, matching the existing golden tests and excluding incidental `.links` metadata; expected structure and code bytes are unchanged. This was an assertion-shape defect, not evidence against the source-sidecar fix. No tests were rerun by this child.

Independent review identified an additional source boundary: still-open fences lost their final body newline, and list/quote source recursion plus assistantVisibleText trimming could remove it before extraction. The lexer now tracks an actual closing fence and removes a source separator only when closed; original container sidecars remain untrimmed, including terminal blank lines omitted by normalized grammar. Assistant source concatenation remains verbatim, with trimming used only to detect blank messages. New extraction and real selector cases cover top-level/list/quote open fences; closed cases retain their existing separator behavior. The older unclosed-list expectation intentionally changes from `echo hi` to `echo hi\n` to assert the newly required exact source body, not a weaker check. No new checks were run by this child.

Matching native artifacts were copied from the selected snapshot's packages/natives/native directory, without loading them: modern SHA-256 `0da5076e73059c4245357b5340eb306023a96fe5be121b601981d9a051a8732f`; baseline SHA-256 `7547f25df36e502f91acc656e43200fe34a39dbd871772965cbdf8d9995af831`. Source/destination hashes matched. The preparation used Python filesystem APIs only on the successful path; two initial hidden cmd mklink attempts returned syntax errors before creating any links. No package scripts, installer, Bun invocation or addon-loading subprocess ran.

Focused commands from the worktree root:

- `C:/Users/IT_Cups/.bun/bin/bun.exe test ./packages/utils/test/marked.test.ts ./packages/tui/test/markdown.test.ts ./packages/tui/test/copy-targets.test.ts ./packages/coding-agent/test/modes/components/copy-selector.test.ts`

These are direct noninteractive Bun invocations, not shell/package-script wrappers; the Markdown virtual terminal uses in-process kitty WASM. The broader existing test files still require the parent's normal no-popup launch review.

Manual TUI proof recipe (parent/user-operated, in an existing terminal; do not change managed launch selection):

1. Launch the fixed source worktree explicitly only after resolving its dependencies; retain the current managed route untouched.
2. Display an assistant fenced Python code sample equivalent to the new regression: leading indentation, a long quoted string containing repeated spaces, and trailing spaces. Include a second sample with tabs, backslashes, backticks and blank lines; do not execute either sample.
3. Reduce terminal width until the quoted string wraps, then widen it. Repeat inside a list and a quote. Confirm body rows add no decorative prefixes and that source spaces are not discarded across visual rows.
4. Open `/copy`, select that assistant turn, press Right to descend, select the code block and press Enter. Paste into an editor with whitespace visualization (not a shell). Compare its bytes to the known sample, especially tabs, source line breaks, blank lines, escapes and trailing spaces; preview width must not alter copied content.
5. Check ordinary prose still word-wraps normally. Record actual terminal/clipboard results before resolving this investigation.

Target | affected? | fix deployed | verified | date
--- | --- | --- | --- | ---
Selected native source snapshot | user-reported | no | no | 2026-12-02
Isolated owner-fork worktree | source fix verified | source only | 308 focused tests; renderer/source-copy probe passed | 2026-12-02

## Tooling limits

The LSP docs were read. This child had no LSP device; the parent queried references and received “No language server found for this action,” so bounded symbol search was used. Tracker ownership lookup reported no sessions/locks; focus publication returned HTTP 503 with durable queue retention. Investigation directory was absent, so docs/investigations/ is the default location. Source branch `fix/command-copy-01a23690` is based on the compatible selected revision, not stale main. Keep this investigation FIX-PENDING until compatible rollout and actual owner-terminal checks.
