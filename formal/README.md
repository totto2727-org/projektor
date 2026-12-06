# Projektor system contract

**Status: partial specification, not a replacement implementation contract yet.** This branch targets external behavior at `55fc5b85`, not the TypeScript class hierarchy. The original `4007ae56` baseline and deliberate failure of its unchanged catalog on the newer target are preserved in the [readiness decision](readiness.md). The reviewed change in the new inventory is the whole-input default for listing Wiki trash: missing input means `{limit:50,offset:0}`. The [coverage register](coverage.md) separates specified behavior, example conformance and open obligations. An interface name, schema or passing test does not specify an operation's postconditions.

## Observable boundary

A client sends REST, MCP, OAuth or browser requests to one of two public adapters. Each adapter passes credentials to a private Core port for current authorization and persistent operations. An independent implementation need not expose internal RPC strings to its public clients. To replace the Workers in place, it must additionally implement the named RPC and binary ports, read the existing data and preserve provider-owned identities. These are separate compatibility targets.

- [Interface inventory](interfaces.ndjson): sorted JSON Lines, one `{family,id,value}` per record. Select `api` or `web` for method and path. `*` is a registration wildcard, not a promise to accept every method. `mcp` describes each built-in tool's input, annotations and discovery text. `core-api` and `core-web` name private operations. `core-result` gives the Effect-exported JSON Schema document for each named result codec, not the final HTTP or MCP envelope. `domain-input` gives the input-side Zod JSON Schema. Custom refinements, transformations and coercions not expressible in JSON Schema still need contracts. `local-ddl` is schema after the native fixture's empty migration replay. It includes SQLite/FTS artifacts and is not a production snapshot or evidence of safe legacy migration.
- [System model](system.fsl): the same scoped project, issue, agent session, lease, claimed path and attached file and public share persist across all commands. A path claim controls coordination, not attachment bytes. Archiving hides a project from default discovery but retains its identity and authorized issue/file reads. Two callers in **different** workspaces use their own valid credentials. They do not impersonate one another. This projection does not cover general roles, every query, failures during compensation, or every phase of a D1/R2 write.
- [Portable vectors](traces.ndjson): one reset or command, its scenario and the expected observation per line. This artifact comes from actual `fslc conformance` output, not a dump of what the native Worker returned. [The trace selector](traces.py) refuses disabled actions. [The native driver](native.replay.ts) sends real HTTP/MCP calls and reconstructs the projection by reading the resources back. The native driver sees only commands, not expected results. An independent comparator checks its observed JSON Lines. See [domain contracts and evidence](domains/README.md) for additional access, feedback and Wiki models.

## Run offline checks

Use an isolated checkout, host Python 3.9+, `nix`, and a trusted FSL 5.3.0 compiler. Tested compiler source `b08e371622f114665a1d928170cdfe926cc39952`, native Z3. The tested local arm64 macOS release's `bin/fslc` SHA-256 is `cb0057b06d84cb878e7e8bbdfaf2242226a0fae2ce96e0f3ea54bb088044ab40`. Other targets need their own trusted binary. The script never downloads a compiler, contacts a deployment, deploys, applies migrations to an existing database, or requires secrets.

```sh
nix develop --command vp install --frozen-lockfile
FSL=/absolute/path/to/fslc sh formal/check.sh
```

Check output is under the printed `tmp/formal/run.*` directory. The script validates FSL formatting, typing, names, bounded depth 8, induction and explicit closure, with strict tags, deadlock and vacuity checks. It regenerates the traces, runs the native Workerd test project against local D1 and R2, rebuilds the interface inventory and compares both artifacts byte-for-byte. Schema drift is a review requirement, not permission to overwrite the expected artifacts. Registered API catalog routes are cross-checked against their declarations. Browser routes are inventoried from maintained declarations, not observed browser visits. New router factories, provider behavior, dynamic plugins or a change in packaging need an independent reachability review.

At this revision the explicit engine closed over 193 states of `ProjektorSystem`. Induction and BMC passed for its safety predicates. Three native traces cover 33 model commands plus three fixture resets. One command actually issues concurrent starts. After each step, the native driver checks scope, project discovery, MCP issue ID/status, stored-byte integrity, attachment metadata, session/lease/path ownership and liveness. It also checks the distinction between private issue visibility and anonymous share access. This demonstrates only the traces and projections described. The `raceStart` model step is an end-of-call contract, **not a proof of any transaction interleaving**. Neither the fixture's elevated rate window nor its heartbeat adjustment tests actual clock advance, a production rate limiter, or provider availability.

## Porting the trace runner

A port can use only the FSL, JSON Lines and this protocol. Never import TypeScript domain logic as its oracle. Keep separate aliases for `home`, `away`, `project`, `issue`, `file` the winning `session` and a synthetic `shareToken`. Resolve returned IDs dynamically and compare them for equality, never against a fixed UUID. A conforming adapter can be written with any HTTP client and access to disposable fixtures.

| Command                                    | Target request / fixture effect                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `reset`                                    | Fresh Home and Away workspaces, each with its own owner and workspace-scoped token. Home has an unarchived project with one `backlog` issue, no running sessions or claims. Upload `fixture.txt` containing UTF-8 `Projektor conformance attachment\n` with `POST /api/files`, multipart `file`, `entityType=issue`, `entityId=<issue>`. Bind its returned ID. Give the issue the fixture title `Portable shared issue`. |
| `start(caller)`                            | `POST /api/agents/start-work` with that caller's token/slug, Home's issue ID, a nonempty `name` and `paths:["src/fixture-file.ts"]`. Bind returned session only on `201`. Validate the issue, lease holder and file path.                                                                                                                                                                                                |
| `raceStart`                                | Send two Home starts with different names on the same issue and path without awaiting the first. Exactly one `201` and one `409`; bind the winner. Either order is legal.                                                                                                                                                                                                                                                |
| `expire`                                   | Fixture-only: the session remains active, but its last heartbeat becomes older than `now - 120` seconds, without running cron. An alternate implementation may advance an isolated deterministic clock.                                                                                                                                                                                                                  |
| `heartbeat`                                | `POST /api/agents/{session}/heartbeat`. An explicit heartbeat revives an active stale session.                                                                                                                                                                                                                                                                                                                           |
| `finish`                                   | `POST /api/agents/finish-work` with `sessionId`, `issue`, `status:"done"`, and `completionReport:{summary:"Complete",verification:"Fixture"}`.                                                                                                                                                                                                                                                                           |
| `setArchive(enabled)`                      | `PATCH /api/projects/{project}` with `archived:enabled`.                                                                                                                                                                                                                                                                                                                                                                 |
| `download(caller)`, `removeObject(caller)` | `GET` or `DELETE /api/files/{file}` with caller's credentials and own workspace selector. Check exact bytes on a successful GET.                                                                                                                                                                                                                                                                                         |

For `mintShare`, send `POST /api/issues/{issue}/share` as Home and bind the 32-hex-character token (and verify `/share/{token}` URL). This scenario admits at most one issued token at a time. `getPublic` sends unauthenticated `GET /api/share/{token}`. `revokeShare` uses authenticated `DELETE /api/issues/{issue}/share`. `expireShare` is a fixture-only clock boundary: `now >= expires_at` for this stored token. The native fixture changes the row, not global time. After each action, independently resolve anonymous visibility and inspect the authorized local storage projection: no token = `Unissued`; a stored but expired token = `Expired`; otherwise `Current`. Verify the stored identifier is SHA-256 of the raw token, never plaintext. On a public `200`, the title and expiry must match the bound issue. The chosen owner's membership is stable; see independent `share.test.ts` for grant revocation and regrant. Archiving suppresses the **public** view while authorized private reads still work.

Normalize HTTP `200`, `201`, `204`, `404`, `409` as `Ok`, `Created`, `Removed`, `Missing`, `Conflict`. Never normalize an unexpected error as absence. Fixture actions yield `Fixture`; the concurrent pair yields `OneWinner` only under the rule above. For **each** step verify:

1. Home's `GET /api/projects?includeArchived=true` still includes the bound project. Absence from `GET /api/projects` is `archived`.
2. `tools/call get_issue` over `POST /mcp/{homeWorkspaceId}` yields the same `id` and either `backlog` or `done`. `issueDone` follows the returned status. A transport success alone does not establish tool success.
3. Read `/api/agents`, `/api/issue-leases`, `/api/file-claims` with `issueId` and `includeStale=true`. At most one active session and one of each claim. Check IDs, path and all `live` flags. `fresh` is the session's `live` flag, false if absent. Actual active-session presence defines `Running`; otherwise the already completed issue defines `Finished`, else `Ready`.
4. `GET /api/files?entityType=issue&entityId={issue}` returning the bound attachment is `objectPresent`. Verify Home's GET by file ID independently: exact bytes if present, `404` after removal. These checks do not establish that a now-unreachable R2 key was physically erased.

### Run an independent implementation

```sh
python3 formal/replay.py requests > requests.ndjson
# Replace ./other-language-driver with your adapter. It needs disposable local fixtures.
./other-language-driver < requests.ndjson > observed.ndjson
python3 formal/replay.py compare < observed.ndjson
```

Input rows contain exactly `ordinal` (one-based), `scenario` and `action`. Emit one row for every input in order with these same fields plus `actual`, reconstructed from your implementation. Compare after requests finish: missing, extra, reordered, type-incorrect, or unequal rows fail. The included native replay uses this very split. `formal/check.sh` also removes the attachment ownership condition from a disposable model and expects `INV-SYS-003` to fail. Then it changes one expected foreign deletion to success and requires the independent native observation to reject it. Both controls must fail for their specified reason.

### Run the browser document contract

```sh
PYTHONDONTWRITEBYTECODE=1 python3 formal/domains/browser/check.py
# Or run the same 270 packets on a local candidate without building Projektor:
python3 formal/domains/browser/replay.py http://127.0.0.1:9000
```

The first command builds the three real Workers with their official acceptance-only Vite configs, starts the preview with fresh private storage and no remote credentials, then stops the host it started. It refuses to reuse ports 4392/4393. A standalone HTTP client sends the full request matrix without following redirects. Each response must have the expected status and specified headers/error; for redirects this includes the exact local `Location` and `private, no-store`. These are native document form HTTP observations, not a simulated browser or proof of hydration, markup, JavaScript, or keyboard behavior. [Portable packets](domains/browser/packets.ndjson) distinguish wrong content type, a body exceeding 8192 bytes, missing/foreign origin, cross-site metadata, malformed intent, and local/external redirect. The model checks the precedence of those failures. The matrix uses one representative per equivalence class, not every possible URL or byte stream.

## Private service-binding contract

[Implement or replay the Core wire protocol](domains/rpc/README.md). The language-neutral registry describes positional inputs and selected success codecs for all 223 named Core operations. A separate two-caller FSL model defines origin and transport outcomes. Its portable replay tests the actual codecs, and does not certify the business logic behind each operation.

## Persistence and recovery

The [storage port](domains/persistence/README.md) includes 39 ordinary tables, both search indexes as virtual tables, the whole foreign-key graph, and commitment versus rollback and reopen. The three-Worker command also reads a populated, D1-only restored copy on a new host with cold caches. This is not evidence about an authorized production restore or an unsafe historical upgrade.

## Replacement acceptance gate

See the [readiness decision and exact #24 revalidation](readiness.md) for the measured coverage, missing contracts and tested instructions for a new detached checkout. The existing implementation and the formal abstractions are verified separately.

For each interface, a replacement needs its wire contract **and** a state transition or pure query over shared entities: accepted and rejected inputs, precedence of competing failures, returned values, allowed nondeterminism, committed effects (including audit writes on some rejections), invariants across two clients and recovery at external failure boundaries. Test alternate runtimes against the **same** vectors and observations, including restart with persisted data and a cold, no-JavaScript browser. Score implementation conformance separately from FSL closure. Do not call the system rewrite-ready while a behavior row below lacks this material.

### Machine-readable replacement ledger

```sh
python3 formal/readiness.py                # Check identifiers, model requirement IDs and evidence paths
python3 formal/readiness.py --list         # One status per API, Web, MCP, Core operation and global obligation
python3 formal/readiness.py --require-spec-complete  # Could an independent team implement this specification?
python3 formal/readiness.py --require-complete       # Did a particular replacement actually match?
```

[Evidence](evidence.json) names the actual model requirement, observation scope and evidence class. A passing related source test does not automatically mark a public operation replayed. An `ingress-only` tool has evidence of preliminary argument handling, not its command, query, authorization or side effects. Registering a new route without an author-written system contract adds an `unmapped` item, even if its shape is already cataloged. [Specification claims](specification-claims.json) and [replacement claims](replacement-claims.json) are intentionally empty. A reviewed specification needs separate evidence and rationale for the wire shape, validation/error ordering, durable state/query, authority, timing/concurrency, persistence/external failures, reference replay and a language-neutral conformance oracle. Writing an alternate implementation is **not** a prerequisite to meeting the specification gate. An actual replacement, if proposed, has a separate stronger gate: replay its ports independently against that oracle. Whole-system recovery, real persisted migrations, bindings, browser and binary semantics are separate gates. A file-existence check does not validate the truth of a claim; require independent review and execution. The complete gate is not part of normal CI while design is in progress.

The three-Worker command also drives the Sprint contract against the **public API**, using no TypeScript/application functions as a fixture or oracle. To test a different **disposable loopback** implementation with a pre-provisioned local interactive user, stream commands and compare independently:

```sh
python3 formal/replay.py requests --vectors formal/domains/planning/traces.ndjson > sprint.requests
python3 formal/domains/planning/driver.py --disposable-origin http://127.0.0.1:9000 --workspace projektor < sprint.requests > sprint.actual
python3 formal/replay.py compare --vectors formal/domains/planning/traces.ndjson < sprint.actual
```

Each run creates fresh local test projects and issues. The canonical host uses a fresh directory and does not connect to deployed services. The port driver has no credentials, redirect following, test-only SQL capability or fallback to production. Passing one domain driver does not demonstrate substitutability of the full candidate.

The same three-Worker check runs [MCP discovery and conditional workflow retrieval](domains/identity/discover.py). Use the Sprint commands above with `domains/identity/traces.ndjson` and `domains/identity/discover.py` to test these ports on another disposable host. This driver obtains a short-lived read-only workspace token from the fixture's local human session. No secrets are fixtures or outputs. A full response must contain the canonical [workflow document](domains/identity/workflow.json), not merely a document and hash that agree with each other.

For forward-porting: the later [non-functional requirements at `eb5f4fef`](https://github.com/totto2727-org/projektor/blob/eb5f4fef/docs/non-functional-requirements.md) distinguish edge-owned operating limits from application-owned guards and give verification units. Reconcile changes in input units, parser budgets and middleware order against the exact merge base before promoting any claim. This later document does not change what was run on `4007ae56`. No local proof establishes production settings or capacity.
