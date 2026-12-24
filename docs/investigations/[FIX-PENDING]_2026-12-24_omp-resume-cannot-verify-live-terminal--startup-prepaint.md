# Live terminal cannot verify picker or UUID resume

- Started 2026-12-24. Linux, managed `omp-bg` running fork `bfe21a0151` and protocol-1 broker. Both `omp -r` selection and `omp -r <uuid>` route to the same guarded attachment.
- The original journal existed, open by the matching broker child. Broker discovery knew the UUID via the external mapping but the listener had no connected native client. Attaching read-only with `asess attach <broker-id> --read-only` rendered the matching UUID; detaching left the journal byte-identical. No takeover, restart, transcript edit or ownership bypass.
- `InteractiveMode` adopted a running startup frame, skipped `#startShell`, and never subscribed to broker challenges. Move broker connection to the common path after binding the shell, without starting the terminal twice. Keep both identity checks before showing the screen and granting input.

## Evidence and checks

- Isolated Linux PTY, production broker and launcher, offline `--prepaint force -r <fixture>`: `bfe21a0151` refused the guarded connection. The fixed binary attached writable by UUID and picker, keeping one PID and unchanged journal. A hand-written header was invalid; use `SessionManager.create` and `ensureOnDisk` for the fixture.
- The initial 12-second observation ended before native readiness. A bounded comparison traced only action names, time and UUID in isolated brokers. The fixed build published the matching ID after 13.82 seconds and answered two challenges per view (attach and claim). The old build rendered the saved session but sent no subscription or publication in 40 seconds and refused guarded attachment. Discovery from a mapping is not proof of ownership.
- Regression: `packages/coding-agent/test/startup-composer.test.ts` exercises adoption, session publication and a live challenge for the canonical file; run alongside `managed-resume.test.ts` and `main-cross-project-resume.test.ts`.

## Local rollout and rollback

- Linux: the managed launcher-only installer selected private build `1b8513325f317467` (SHA-256 prefix) after preview, changing only `routes.json` and `ownership.json`. Both Atlas runtime snapshots and all processes were retained. Undo via `AI-Agents` with `.venv/bin/python oh-my-pi/install.py --restore "$HOME/.omp/ai-agents/backups/97f346e3b22c4ed2b63b905de9b24b50/manifest.json" --apply`.
- The installed binary passed `--smoke-test` and the isolated uninstrumented PTY test: UUID and picker displayed the saved transcript and granted writable views, each detached cleanly without a journal change or second child. The three focused files passed 33 tests. Repository checks remain limited by missing Cargo, pre-existing formatting drift and unrelated JS prelude declaration errors.
- Existing processes do not acquire the new bridge. Use explicit `asess attach <broker-id>` until they exit normally. Do not silently downgrade UUID verification or restart a running session.
