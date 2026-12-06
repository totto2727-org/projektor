# Browser form input grammar and admission

This is the portable browser-adapter contract for **how native HTML POST forms are admitted and decoded**, not what the underlying business commands do. It indexes all 49 Web POST routes registered in [`interfaces.ndjson`](../../interfaces.ndjson) across project (3), planning (6), issues (14), feedback (6), settings (11), attachment upload (1), and wiki (8). Reaching `Domain` is never evidence that a command executed, authorized, or committed.

## Admission modes and precedence

[FormAdmission](submission.fsl) classifies every Web POST handler into seven admission policies and proves two invariants (`INV-FORM-001`, `INV-FORM-002`) across all 9 reachable states:

- **`Automatic` (3 routes: `/projects/new`, `/projects/description`, `/projects/archive`)**: Effect HTTP payload decoding runs before the same-origin guard. A non-form media type returns `415` (`Unsupported`) and an empty form returns `400` (`Invalid`) even on a cross-origin request. A well-formed cross-origin request is rejected with `403` (`Origin`).
- **`Raw` (37 routes across planning, issues, feedback, settings)**: The same-origin guard runs first (`403` `Origin`), then URL-encoded form decoding (`400` `Invalid`), then handoff to `Domain`.
- **`Multi` (1 route: `/attachments/upload`)**: Same-origin guard runs first (`403` `Origin`), then multipart media check (`415` `Unsupported`), then multipart field/file validation (`400` `Invalid`), then handoff to `Domain`.
- **`Address` (3 routes: `/wiki/:id/trash`, `/wiki/:id/undo`, `/wiki/:id/verify`)** and **`Existing` (2 routes: `/wiki/:id/move`, `/wiki/:id/revisions/:revisionId/restore`)**: Same-origin guard runs first (`403` `Origin`), then target lookup (`404` `NotFound` when the addressed page is absent) without disclosing target presence on cross-origin requests.
- **`WikiRaw` (1 route: `/wiki/:id/attachments/remove`)**: Same-origin guard runs first (`403` `Origin`), then form decoding (`400` `Invalid`), then handoff to `Domain`.
- **`Draft` (2 routes: `/wiki/new`, `/wiki/:slug/edit`)**: Same-origin guard runs first (`403` `Origin`), non-form media returns `400` (`Invalid`), an empty URL-encoded form returns a `400` HTML recovery document (`Recovery`), and valid form input hands off to `Domain`.

## Language-neutral field grammar

[`ports.ndjson`](ports.ndjson) records every Web POST route's policy, codec identifier, required/optional field names, and cross-field checks. [`rules.json`](rules.json) defines the portable scalar, codepoint/UTF-16 length, date, URL, UUID, multi-value list, origin-list, and file rules without importing TypeScript or Effect.

[`grammar.py`](grammar.py) generates 820 concrete coercion and rejection cases across all 39 published acceptance schemas (covering 40 routes; the remaining 9 routes have private/non-exported or bodyless handlers checked over HTTP) and writes per-route SHA-256 commitments to [`coverage.ndjson`](coverage.ndjson). [`input.replay.ts`](input.replay.ts) replays all 820 cases against the actual registered Effect schemas.

## Three-Worker HTTP replay and readiness accounting

[`public.py`](public.py) runs against the disposable local three-Worker server (invoked by `formal/domains/browser/check.py`):

1. Verifies cold SSR `<form method="post">` field sets on six representative pages (`/`, `/issues`, `/wiki/new`, `/settings/groups`, `/settings/tokens`, `/feedback`) against `ports.ndjson`.
2. Replays all 42 initial `FormAdmission` vectors from [`packets.ndjson`](packets.ndjson) across all seven handler modes (origin, media encoding, empty input, and normal submission).
3. Runs a negative control mutating `Automatic` + `WrongMedia` + cross-origin from `Unsupported` to `Origin`, confirming [`packets.py`](packets.py) rejects the precedence regression.

In [`readiness.py`](../../readiness.py), `form-admission` projects onto all 49 Web POST routes as `ingress-only` when no behavioral model exists (preserving `partial` for routes already covered by `cold-navigation`). Form admission evidence never increments business-logic completion counts.
