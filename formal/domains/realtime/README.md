# Optional realtime publication

An issue write is durable independently of a WebSocket notification. The hub is **unbound in the application stack at this revision**. A test-only bound namespace is useful for specifying this conditional integration; it is not a reason to enable it, create a migration or contact production.

## Port contract

1. `GET /api/realtime` uses the normal workspace selector. `GET /api/workspaces/:slug/realtime` selects the named workspace. Both run the usual workspace authentication first. If the hub is absent, both return `501` with the same JSON error, including when the caller asks to upgrade. Its historical diagnostic string is captured by the public driver; its mention of Wrangler is not a deployment instruction. With a hub, a regular HTTP request returns `426` and the text `Expected Upgrade: websocket`. A successful, authenticated upgrade returns `101` and a fresh connection. Binding selection is an instance configuration, not a public client action.
2. The API routes the connection to a hub keyed by workspace ID. The hub consults Core for the current user, workspace role and visible project IDs before accepting. Ordinary text messages and each eligible broadcast recipient refresh the snapshot from Core. A connection does not permanently confer the role present at upgrade. Preserve workspace isolation and current project visibility; a topic filter is not an authorization capability. Different devices have independent subscriptions. The selected traces use one authorized owner, not every authorization transition.
3. A text `{"action":"ping"}` yields `{"type":"pong","timestamp":T}`. `T` is epoch seconds. A text `subscribe` replaces that socket's filters. Acknowledgment is `{"type":"subscribed","filters":{…},"timestamp":T}` with absent fields omitted. An explicitly supplied `eventTypes:[]` is observably different in the acknowledgment from an omitted filter, though neither restricts topics. Strings such as `issue.created` match exactly; `issue.*` matches `issue` or a `.`-delimited child such as `issue.created`, not `issues.created`. A nonempty list is an OR of its entries. Client project filters are constrained to current visibility. The recipient must still meet visibility and filter rules at delivery. There is no event log cursor or past-event replay on initial connection or reconnection.
4. Canonical publisher data is `{type,workspaceId,projectId?,data,timestamp}`. After a successful issue-creation batch, emit `issue.created` with `data:{id,number,title,status}`, using the saved issue ID, project-local number and resolved status key. A connected matching subscriber receives that data. An unmatched, closed or absent subscriber does not. Do not invent a global total order across concurrent writes. Handshake, ping and subscribe replies are not domain events.
5. Publication is best effort, not an outbox transaction. If no hub is configured, the publisher does nothing. Otherwise it constructs a full envelope with the current workspace ID and server time, and dispatches it to that workspace's hub. A `waitUntil` port can retain the pending delivery; absent that port, await settlement. A synchronous lookup error or a rejected delivery does not roll back the database write. No acknowledgment, retry, durable backlog or exactly-once delivery is promised to public callers. A reconnecting client must make authoritative reads to catch up. The fixture exercises a synchronous lookup failure; this is not a general proof about arbitrary crashes or timing.
6. A normal close is acknowledged with a normal close code; a new socket starts without the previous topic filter. A separate existing native suite exercises additional close codes and selected membership/role changes. Treat independent regression tests separately from model-selected observations.

### Other publishers to implement

Source inventory, **not model-checked payloads**: issue updates emit `issue.updated` or `issue.status_changed` with `{id,updates}` after the write; a completion report can also emit `comment.created`. Issue deletion emits `issue.deleted` with `{id}`. Comment creation emits `comment.created` with `{id,issueId,authorId}`, edits/deletes emit `{id,issueId}` with the corresponding topic. Lease claim/release and file-claim create/release events carry issue, agent, lease or path identifiers appropriate to the action. In particular, a bulk release spanning projects is grouped by project before dispatch. Event-specific admission, transaction failure, grouping, side-effect ordering and cross-project visibility still need more conformance evidence. Sources: `src/services/commands/{realtime,issue-creation,issue-update,issues,comments,issue-leases,file-claims,file-claim-releases}.ts`, `src/api/{routes/realtime,realtime/workspace-hub}.ts`, `src/core/api/public-operations.ts`.

## Distinct evidence

- [The finite model](notifications.fsl) closes at 78 states. The Python [record and subscription implementation](reference.py) accepts commands without expected answers. It builds an inbox from topic patterns and actual committed records. All 496 enabled FSL transitions match its projection. One socket, one project, a finite topic set and at most three successful creations are bounds of the model, not limits of the product.
- [Three selected traces](traces.ndjson) have 29 native observations. The [Workerd driver](socket.replay.ts) opens the actual native API/DO/Core connection, checks frames on an accepted WebSocket, and rereads durable D1 rows. The creation command in these traces receives a test context so only the notification lookup can fail. It does not install a public fault-injection endpoint. After a settled command, a ping/pong fence separates received notifications from control messages; there is no sleep-based negative observation. A separate end-to-end check sends two concurrent **public REST** creates through API and Core. It compares returned IDs, saved rows and received payloads as sets, without using reply order as the oracle.
- The [public driver](public.py) selects only `without-a-hub` for the unbound three-Worker distribution. It checks both HTTP surfaces, an issue command and an independent query against a fresh disposable installation. It does not expose or enable the optional binding. The browser/port suite and the populated restart suite use separate temporary storage so that unrelated traffic cannot exhaust a later fixture's operating limits. No limits are disabled and failed requests are not retried.
- The negative control simulates a lost notification rolling back a committed issue. A conforming oracle must reject it even though no WebSocket frame was observed.

```sh
FSL=/absolute/path/to/fslc sh formal/check.sh
PYTHONDONTWRITEBYTECODE=1 python3 formal/domains/browser/check.py

# An alternative configured runtime can implement the same action/observation protocol.
V=formal/domains/realtime/traces.ndjson
python3 formal/replay.py requests --vectors "$V" > requests.ndjson
python3 formal/domains/realtime/reference.py replay < requests.ndjson > observed.ndjson
python3 formal/replay.py compare --vectors "$V" < observed.ndjson

# An independently implemented, unbound disposable HTTP runtime needs no Workerd imports.
python3 formal/replay.py requests --vectors "$V" --scenario without-a-hub > unbound.requests
python3 formal/domains/realtime/public.py --disposable-origin http://127.0.0.1:4392 --workspace projektor < unbound.requests > unbound.actual
python3 formal/replay.py compare --vectors "$V" --scenario without-a-hub < unbound.actual
```

Unspecified by this finite contract: durable-object eviction/reactivation, slow-client backpressure, mixed-credential schedules, timing of asynchronous completion relative to the HTTP reply, alternative realtime plugins, all event families and all failures. No deployment state or enabled-production claim follows from an exported class or a local native socket.
