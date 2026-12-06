# Planning & Links Formal Specification (`formal/domains/planning-and-links/`)

Finite FSL 5 specifications and real runtime conformance replays closing 27 unmapped interfaces across sprint lifecycle (`core-api`, `core-web`, Web `/sprints` & `/epics`), issue links, attachments & Wiki attachment search, public share capability & workspace brand logo (`GET /api/share/:token/logo`), bulk feedback actions, and `apiRealtimeSnapshot`.

## Specifications

| Spec                | File            | Explicit States | Closure                                           | Invariants (State + Trans) | Reachables | Deadlocks |
| ------------------- | --------------- | --------------: | ------------------------------------------------- | -------------------------: | ---------: | --------: |
| `SprintLifecycle`   | `sprints.fsl`   |              33 | `proved` / `unbounded` (`induction` & `explicit`) |                  3 (1 + 2) |          4 |         0 |
| `PlanningArtifacts` | `artifacts.fsl` |             745 | `proved` / `unbounded` (`induction` & `explicit`) |                  3 (2 + 1) |          5 |         0 |

## Verification & Replay

Run the self-contained verification script from the repository root:

```sh
sh formal/domains/planning-and-links/check.sh
```

`check.sh` verifies:

1. `fslc 5.3.0` `fmt --check`, `check`, `lint --strict-names`, and `verify` (`bmc`, `induction`, `explicit` with unbounded closure, `--vacuity error --strict-tags --deadlock error --no-cache`) on both specs.
2. Scoped `vp fmt --check` and `vp lint --type-aware` on all TypeScript replay files.
3. Real runtime conformance replay against native D1 + 3-Worker REST/Core API (`sprints.replay.ts`, `artifacts.replay.ts`) and Effect-UI Web/core-web + `apiRealtimeSnapshot` (`web.replay.ts`).
4. `oracle.py compare` trace verification plus three negative controls (`double-complete-sprint`, `revoked-share-logo-access`, and `cross-project-link-rejection`).

## Evidence Integration

See `evidence-patch.json` for the exact machine-readable `formal/evidence.json` entries (27 newly evidenced interface IDs) and coordinator `check.sh` invocation.
