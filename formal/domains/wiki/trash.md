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
