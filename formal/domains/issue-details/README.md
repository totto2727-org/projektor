# Issue Details Formal Domain

Finite FSL 5 specifications, deterministic conformance trace oracles, and real runtime conformance replays for Projektor issue details:

- **`comments.fsl` (`IssueComments`)**: Two ordered comment slots on one scoped issue covering comment CRUD, author-only updates (even Owner/Admin cannot edit another author's comment), author-or-Admin/Owner deletion, ascending creation order, and cross-project/cross-workspace isolation.
- **`attachments-review.fsl` (`IssueAttachmentsReview`)**: URL link and wiki-ref attachment lifecycle, review-status transitions (`fixing`, `in_review`, `changes_requested`, `done`, `clear`), wiki-ref ineligibility, wrong-issue and archived-project rejection, and issue-close review-status cascade (`done` closes active targets to `done`; `cancelled` clears active targets).
- **`queries-leases.fsl` (`IssueQueriesLeases`)**: Issue lease exclusivity, stale-heartbeat reclamation, close-triggered lease release, and visibility/readiness/lease-aware batch, search, and prioritized read projections.

## Running Verification

```sh
FSL=~/.cache/fsl/releases/v5.3-b08e3716/bin/fslc sh formal/domains/issue-details/check.sh
```

`check.sh` runs `fslc` (`fmt --check`, `check`, `lint --strict-names`, `bmc`, `induction`, `explicit` unbounded closure with 0 deadlocks), regenerates and compares all three `.traces.ndjson` oracles via `traces.py`, checks scoped `vp fmt --check` and `vp lint --type-aware`, and executes:

- `comments-review.replay.ts` and `queries-mcp.replay.ts` against the real 3-Worker Cloudflare Workerd runtime (REST API + MCP + Core + D1)
- `web-forms.replay.ts` against the real Web `issueRoutes` + Core SQLite runtime across all 12 `POST /issues/*` form routes and negative controls.

## Coordinator Integration

See `evidence-patch.json` for the machine-readable `formal/evidence.json` entries (67 newly evidenced interface IDs across `api`, `web`, `core-api`, `core-web`, and `mcp`) and the `formal/check.sh` invocation command.
