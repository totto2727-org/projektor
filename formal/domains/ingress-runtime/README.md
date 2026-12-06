# Ingress Runtime Formal Domain

Finite FSL 5 specifications, deterministic conformance trace oracles, and real runtime conformance replays covering the 25 ingress/runtime interfaces:

- **`core-boundary.fsl` (`CoreIngressBoundary`)**: Core API authentication (`apiAuthenticate`), human-only consent workspace lookup (`apiConsentWorkspace`), workspace audience confinement (`apiResolveWorkspace`), project key vs visible-project resolution (`apiResolveProjectIdParam`, `apiResolveVisibleProjectIdParam`), rate-limit window exhaustion/reset (`apiCheckRateLimit`, `apiBumpRateCounter`), and personal connector grant listing/revocation (`apiListConnectorGrants`, `apiRevokeConnectorGrant`).
- **`edge-ingress.fsl` (`EdgeIngressRoutes`)**: Web Worker edge routes (`* /auth/login`, `* /api/workspaces/:workspace/brand/logo`, and all 12 static asset `GET`/`HEAD` routes for `/assets/*`, `/favicon.svg`, `/fonts/*`, `/icon-192.png`, `/icon-512.png`, `/manifest.json`) and API Worker fallback/wiki-redirect routes (`GET *`, `GET /wiki`).

## Running Verification

```sh
FSL=~/.cache/fsl/releases/v5.3-b08e3716/bin/fslc sh formal/domains/ingress-runtime/check.sh
```

`check.sh` runs `fslc 5.3.0` (`fmt --check`, `check`, `lint --strict-names`, `bmc`, `induction`, `explicit` unbounded closure with 0 deadlocks), regenerates and compares both `.traces.ndjson` oracles via `traces.py`, checks scoped `vp fmt --check` and `vp lint --type-aware`, and runs:

- `core-boundary.replay.ts` (`--project node` against real Core SQLite + `OAUTH_KV`)
- `web-ingress.replay.ts` (`--project web` against real `src/web/worker.ts` + Core SQLite + R2)
- `api-fallback.replay.ts` (`--project workers` against real 3-Worker `src/api/worker.ts` + Core + D1)

## Coordinator Integration

See `evidence-patch.json` for the machine-readable `formal/evidence.json` entries (all 25 target interface IDs) and the `formal/check.sh` invocation command.
