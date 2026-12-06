# Agent Coordination Domain (`formal/domains/coordination/`)

Finite FSL 5 specification and native 3-Worker Workerd conformance harness for Projektor's multi-agent coordination surface: agent sessions, issue leases & WIP caps, file claims, and scoped coordination inboxes.

## Files

- `coordination.fsl` — Finite FSL 5 spec (`AgentCoordination`) covering two agent sessions (`AgentA`, `AgentB`), two issues (`Issue1`, `Issue2`) under a project WIP cap of 1, two file paths (`PathX`, `PathY`) with all-or-nothing batch overlap rejection, and scoped `workspace` / `issue:<id>` inboxes with `Home`/`Away` workspace isolation.
- `packets.py` — Deterministic projection from `fslc conformance` JSON into `traces.ndjson`.
- `traces.ndjson` — Checked-in language-neutral oracle traces (`lease-wip-and-cleanup`, `file-claim-overlap-and-release`, `scoped-inbox-isolation`).
- `reference.py` — Independent Python reference machine replaying `traces.ndjson`.
- `coordination.replay.ts` — Native Workerd 3-Worker conformance replay (REST + MCP + Core-API RPC) plus explicit runtime negative controls.
- `evidence-patch.json` — Evidence entry matching `formal/evidence.json` and `formal/readiness.py` rules.
- `check.sh` — Self-contained verification script.

## Running

```sh
sh formal/domains/coordination/check.sh
```
