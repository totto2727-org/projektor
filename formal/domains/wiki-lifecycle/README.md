# Wiki Lifecycle Formal Specification (`formal/domains/wiki-lifecycle/`)

Finite FSL 5 specifications and real runtime conformance replays covering the Projektor Wiki lifecycle across REST API (`/api/wiki/*`), Web SSR/forms (`/wiki/*`), `core-api`, `core-web`, and MCP (`wiki_*`) surfaces.

## Specifications

| Spec            | File            | Explicit States | Closure                                           | Invariants (State + Trans) | Reachables | Deadlocks |
| --------------- | --------------- | --------------: | ------------------------------------------------- | -------------------------: | ---------: | --------: |
| `WikiRevisions` | `revisions.fsl` |              65 | `proved` / `unbounded` (`induction` & `explicit`) |                  5 (2 + 3) |          3 |         0 |
| `WikiHierarchy` | `hierarchy.fsl` |             104 | `proved` / `unbounded` (`induction` & `explicit`) |                  4 (3 + 1) |          4 |         0 |
| `WikiGraph`     | `graph.fsl`     |             167 | `proved` / `unbounded` (`induction` & `explicit`) |                  6 (4 + 2) |          5 |         0 |

## Verification & Replay

Run the self-contained verification script from the repository root:

```sh
sh formal/domains/wiki-lifecycle/check.sh
```

`check.sh` verifies:

1. `fslc 5.3.0` `fmt --check`, `check`, `lint --strict-names`, and `verify` (`bmc`, `induction`, `explicit` with unbounded closure, `--vacuity error --strict-tags --deadlock error --no-cache`) on all three specs.
2. Scoped `vp fmt --check` and `vp lint --type-aware` on all TypeScript replay files.
3. Real runtime conformance replay against native D1 + 3-Worker REST/MCP (`revisions.replay.ts`, `hierarchy.replay.ts`, `graph.replay.ts`) and Effect-UI Web/core-web (`web.replay.ts`).
4. `oracle.py compare` trace verification plus three negative controls (stale-revision CAS conflict, ancestor-cycle move, and non-expired trash purge).

## Evidence Integration

See `evidence-patch.json` for the exact machine-readable `formal/evidence.json` entries and coordinator `check.sh` invocation.
