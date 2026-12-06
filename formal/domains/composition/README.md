# One issue, two synchronized state projections

An issue has a single lifetime even when two services describe it differently. [IssueAggregate](aggregate.fsl) specifies what happens when a caller combines directed links and workspace custom fields on **the same issue**. It does not infer cross-domain behavior just because each component passed its own tests.

## Port contract

Start a disposable workspace with two distinct issues A (`JOIN-1`, `Original`) and B (`JOIN-2`, `Control`) in one writable project. No directed edge or `aggregate_value` definition exists. Keep the server-issued issue, edge and definition IDs; a display title is not an identity. The text definition has label `Aggregate value`. Each `write` requests the title opposite the current title (`Original` or `Revised`) and the string `amber` in the same patch. B is never edited. The six actions are:

| Aggregate | Relation component                  | Field component                             | Observable outcome                                                                                                   |
| --------- | ----------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `link`    | Add `A blocks B`                    | Stutter                                     | 201 with a new edge ID, or 409 for an existing edge. Only offered while A exists.                                    |
| `unlink`  | Remove the remembered directed edge | Stutter                                     | 200 when present, else 404. A previously issued edge ID cannot refer to a recreated edge.                            |
| `define`  | Stutter                             | Define text key                             | 201 with a definition ID, or 409 for a duplicate. Independent of A's lifetime.                                       |
| `write`   | Stutter                             | Update existing A with text value and title | 404 if A is gone, else 400 for an unknown field, else 200. No write on rejection.                                    |
| `forget`  | Stutter                             | Delete remembered definition                | 404 when absent, 409 while a value uses it, else 200.                                                                |
| `erase`   | Delete A                            | Delete A **in the same step**               | 200. Both presentations of the edge and A's value vanish. B and the definition survive. Only offered while A exists. |

Read REST issue detail by UUID. A presents a `blocks` edge and B a `blocked_by` edge with the same link ID; B exposes A's **current** title, even after a field/title update that did not touch the edge. When no rows exist, REST returns empty `links` and `customFields`. MCP `get_issue` by project/number, selecting `title`, `links` and `customFields`, returns these same fields, including existing empty lists. For deleted A the REST UUID returns 404; the MCP ref returns a tool-level `not_found`. A value stored on A never appears on B. Read workspace definitions separately from both issue reads.

## What is proved and what was observed

1. `formal/check.sh` checks all FSL models with a pinned checker. For the composition, [product.py](product.py) reads the three actual `fslc conformance` graphs. At each reachable triple it checks shared identity, the persistent projection, enabledness **in both directions** for every aggregate action, and the normalized result of each participating component. Nonparticipants stutter. Every reachable aggregate state must have a witness. The explored relation has 33 aggregate states, 109 triples and 624 enabled labelled steps. The 609 diamonds count pairs at related triples, not unique database transactions. They check identical persistent results and the return value of each action in either order (the last-result register need not agree). The negative control that silently stutters the field half of `erase` fails even though both original component graphs still satisfy their own invariants.
2. [traces.ndjson](traces.ndjson) contains 20 selected snapshots in two histories. [public.py](public.py) gets commands **without** expected values, writes through REST, and re-reads A and B by UUID and by human-readable MCP ref under a workspace-bound reader. `overlap.py` releases `link` and `write` together on two independent HTTP connections after `define`. `host.py` checks both individual write statuses and the final public state against the two separately generated serial model histories. These finite observations do not prove that all concurrent requests serialize.

```sh
FSL=/absolute/path/to/pinned/fslc sh formal/check.sh
PYTHONDONTWRITEBYTECODE=1 python3 formal/domains/browser/check.py
# To test another implementation, supply equivalent disposable fixtures, then:
python3 formal/replay.py requests --vectors formal/domains/composition/traces.ndjson | \
  YOUR_ADAPTER | python3 formal/replay.py compare --vectors formal/domains/composition/traces.ndjson
```

**Limits.** The relation is exhaustive only for the reachable finite product under these six synchronized action labels. It is not a refinement of every action in either original model, a proof for all 24 models, or a proof about the Workers runtime. Data-dependent visibility, unbounded rows, all link kinds and field types, competing deletes, crashes during commit, subscriptions and activity ordering need distinct composition maps and independent observations. Release/checker evidence and implementation conformance have different subjects.
