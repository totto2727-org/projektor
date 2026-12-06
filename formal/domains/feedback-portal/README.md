# Feedback Portal Formal Specification (`formal/domains/feedback-portal/`)

Finite FSL 5 specifications and real runtime conformance replays covering the Projektor Feedback Portal across public CORS/POST submission (`/api/feedback/submit`), authenticated source management and triage (`/api/projects/:id/feedback*`, `/api/feedback-sources/:sourceId`), Web SSR/forms (`/feedback/*`), `core-api`, `core-web`, and MCP feedback tools.

## Specifications

| Spec             | File         | Explicit States | Closure                                           | Invariants (State + Trans) | Reachables | Deadlocks |
| ---------------- | ------------ | --------------: | ------------------------------------------------- | -------------------------: | ---------: | --------: |
| `FeedbackSource` | `source.fsl` |             247 | `proved` / `unbounded` (`induction` & `explicit`) |                  6 (3 + 3) |          6 |         0 |
| `FeedbackTriage` | `triage.fsl` |             173 | `proved` / `unbounded` (`induction` & `explicit`) |                  4 (1 + 3) |          4 |         0 |

## Verification & Replay

Run the self-contained verification script from the repository root:

```sh
sh formal/domains/feedback-portal/check.sh
```

`check.sh` verifies:

1. `fslc 5.3.0` `fmt --check`, `check`, `lint --strict-names`, and `verify` (`bmc`, `induction`, `explicit` with unbounded closure, `--vacuity error --strict-tags --deadlock error --no-cache`) on both specs.
2. Scoped `vp fmt --check` and `vp lint --type-aware` on all TypeScript replay files.
3. Real runtime conformance replay against native D1 + 3-Worker public CORS/POST, REST, and MCP (`source.replay.ts`, `triage.replay.ts`) and Effect-UI Web/core-web (`web.replay.ts`).
4. `oracle.py compare` trace verification plus three negative controls (`rotated-token-accepted`, `revoked-token-accepted`, and `cross-origin-cors-leak`).

## Evidence Integration

See `evidence-patch.json` for the exact machine-readable `formal/evidence.json` entries (50 newly evidenced interface IDs) and coordinator `check.sh` invocation.
