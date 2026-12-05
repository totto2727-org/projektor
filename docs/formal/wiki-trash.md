# Wiki trash and restore contract

The model covers one existing Wiki page, its stable ID and scope, and at most one live page that can reuse its slug. It specifies outcomes and visible state, not HTTP, SQL, or TypeScript mechanics. A port to another language must preserve the ordering below and retain the target's identity and contents after restore.

| Request | Conditions, in order                                      | Result                                                     |
| ------- | --------------------------------------------------------- | ---------------------------------------------------------- |
| Trash   | Target belongs to another workspace or is already trashed | `404`; no change                                           |
| Trash   | Caller cannot manage the live page                        | `403`; no change                                           |
| Trash   | Otherwise                                                 | `200`; target becomes invisible to the normal reader       |
| Restore | Target belongs to another workspace                       | `404`; no change                                           |
| Restore | In-scope target is already live                           | `400`; no change                                           |
| Restore | Caller cannot manage the trashed page                     | `403`; no change, even when the slug is occupied           |
| Restore | Another live page holds the slug                          | `409`; target stays trashed and the occupant stays visible |
| Restore | Otherwise                                                 | `200`; original ID, slug, and contents are visible again   |

Workspace owners and administrators can manage both scopes. For the member in the model, only a current project-admin grant authorizes the two operations, and only for a project page. The viewer has no administrative grant in this fixture. The adapter uses a distinct workspace and token for the foreign owner. The model does not cover descendants, purge, retention, concurrent writes, replication delays, or how the identity service authenticates credentials.

## Evidence and limits

With FSL 5.3.0, bounded verification passed to depth 8, induction proved the safety obligations, and explicit exploration closed over all 132 abstract states. The mutation run rejected 77 of 134 model mutants; 57 survived. The conformance artifact has 2,112 vectors, including 620 disabled fixture steps. Three selected traces exercise 29 steps against the built API and Core Workers with migrated local D1. The replay checks statuses and reads back page IDs, slugs, bodies, and group grants. This is not a proof of the implementation or a claim that every vector was replayed.

The external `fsl-testgen` expects `fslc testgen-input`, which this archive does not provide. The built-in Vitest generator expects synchronous adapter calls. The replay uses `fslc conformance` so it can await the real Worker requests. Changing the expected slug conflict to success made the replay fail on the actual `409`; the original vectors passed again.

See [Verify Wiki trash and restore](../../.agents/skills/verify-wiki-trash/SKILL.md) for the opt-in verification procedure.
