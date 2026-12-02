# Preserved native variants

Exact legacy/pending native artifacts discovered while consolidating source. Hashes and source identities are in `inventory.json`; ownership is now this fork. The stable runtime uses `packages/*/src`, not this directory.

- `atlas-persistent/`: native-only snapshot from the pre-existing AI-Agents `atlas-client-integration` worktree. It includes Windows attachments, idle/stop/session-transition fencing and exact controller/session patch manifests. Preserving it does not certify or activate that unfinished integration. Host/transport/broker infrastructure and original staged work remain with their owning AI-Agents integration.
- `accounting-18.18.0.json`: prior Windows package-version pins; current portable accounting source is already maintained on 18.19.0.
- `streaming-limits-18.14.2.json`: original deployment pins; maintained streaming implementation comes from the later native source commit ported into 18.19.0.

Do not apply these version-pinned manifests to newer source or edit installed packages. Future native repairs/ports belong in this fork, with supported integration work remaining in AI-Agents.
