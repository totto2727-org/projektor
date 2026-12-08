import { Array, Effect, Predicate, identity } from 'effect'
import { z } from 'zod'

import { effectiveProjectRole, isWorkspaceAdmin } from './access.ts'
import { NotFoundError, ValidationError } from './errors.ts'
import type { ServiceCtx } from './types.ts'

const MIN_ACTIVITY_PAGE_SIZE = 1
const MAX_ACTIVITY_PAGE_SIZE = 200
const DEFAULT_ACTIVITY_PAGE_SIZE = 50

const ListProjectActivitySchema = z.object({
  projectId: z.uuid(),
  since: z.number().int().optional(),
  limit: z.number().int().min(MIN_ACTIVITY_PAGE_SIZE).max(MAX_ACTIVITY_PAGE_SIZE).default(DEFAULT_ACTIVITY_PAGE_SIZE),
})

export interface ActivityEvent {
  type: string
  actor?: string
  entity_type: string
  entity_id: string
  entity_ref: string
  summary: string
  created_at: number
}

type StoredActivityEvent = Omit<ActivityEvent, 'actor'> & { actor: string | null }

const toActivityEvent = ({ actor, ...event }: StoredActivityEvent): ActivityEvent =>
  Predicate.isNullish(actor) ? event : Object.assign(event, { actor })

const activitySinceFilter = (since: number | undefined, column: string): string =>
  Predicate.isNotNullish(since) ? `AND ${column} >= ?` : ''

const activitySinceParams = (since: number | undefined): number[] => (Predicate.isNotNullish(since) ? [since] : [])

const buildIssueCreatedQuery = function buildIssueCreatedQuery(
  ctx: ServiceCtx,
  { projectId, since, limit }: z.infer<typeof ListProjectActivitySchema>,
): D1PreparedStatement {
  return ctx.db
    .prepare(
      `SELECT 'issue_created' AS type, i.created_by_id AS actor,
		        'issue' AS entity_type, i.id AS entity_id,
		        p.key || '-' || CAST(i.number AS TEXT) AS entity_ref,
		        i.title AS summary, i.created_at
		 FROM issues i JOIN projects p ON i.project_id = p.id
		 WHERE i.project_id = ? AND i.workspace_id = ? ${activitySinceFilter(since, 'i.created_at')}
		 ORDER BY i.created_at DESC LIMIT ?`,
    )
    .bind(projectId, ctx.workspaceId, ...activitySinceParams(since), limit)
}

const buildIssueCommentQuery = function buildIssueCommentQuery(
  ctx: ServiceCtx,
  { projectId, since, limit }: z.infer<typeof ListProjectActivitySchema>,
): D1PreparedStatement {
  return ctx.db
    .prepare(
      `SELECT 'issue_commented' AS type, ic.author_id AS actor,
		        'issue' AS entity_type, i.id AS entity_id,
		        p.key || '-' || CAST(i.number AS TEXT) AS entity_ref,
		        'Comment on: ' || i.title AS summary, ic.created_at
		 FROM issue_comments ic
		 JOIN issues i ON ic.issue_id = i.id
		 JOIN projects p ON i.project_id = p.id
		 WHERE i.project_id = ? AND i.workspace_id = ? ${activitySinceFilter(since, 'ic.created_at')}
		 ORDER BY ic.created_at DESC LIMIT ?`,
    )
    .bind(projectId, ctx.workspaceId, ...activitySinceParams(since), limit)
}

/* Activity events issue_status_changed (via activity log)
 * PROJ-869: this used to json_extract over a `diff` blob that could carry the
 * issue's full new body text (services/issues.ts's buildUpdateDiffCore stored
 * `diff.body` verbatim), so parsing it to check for `$.status` cost a full-body
 * JSON parse on every row. Update diffs now only record a `bodyChanged` marker
 * (not the text), so `diff` is always small and this json_extract stays cheap
 * regardless of the issue's body size. */
const buildIssueStatusChangeQuery = function buildIssueStatusChangeQuery(
  ctx: ServiceCtx,
  { projectId, since, limit }: z.infer<typeof ListProjectActivitySchema>,
): D1PreparedStatement {
  return ctx.db
    .prepare(
      `SELECT 'issue_status_changed' AS type, a.actor_id AS actor,
		        'issue' AS entity_type, i.id AS entity_id,
		        p.key || '-' || CAST(i.number AS TEXT) AS entity_ref,
		        'Status changed: ' || i.title AS summary, a.created_at
		 FROM activity a
		 JOIN issues i ON a.entity_id = i.id
		 JOIN projects p ON i.project_id = p.id
		 WHERE a.entity_type = 'issue' AND a.action = 'updated'
		   AND a.workspace_id = ? AND i.project_id = ?
		   AND json_extract(a.diff, '$.status') IS NOT NULL
		   ${activitySinceFilter(since, 'a.created_at')}
		 ORDER BY a.created_at DESC LIMIT ?`,
    )
    .bind(ctx.workspaceId, projectId, ...activitySinceParams(since), limit)
}

const buildWikiPageQuery = function buildWikiPageQuery(
  ctx: ServiceCtx,
  { projectId, since, limit }: z.infer<typeof ListProjectActivitySchema>,
): D1PreparedStatement {
  return ctx.db
    .prepare(
      `SELECT 'wiki_page_created' AS type, wp.created_by_id AS actor,
		        'wiki_page' AS entity_type, wp.id AS entity_id,
		        wp.slug AS entity_ref, wp.title AS summary, wp.created_at
		 FROM wiki_pages wp
		 WHERE wp.project_id = ? AND wp.workspace_id = ? AND wp.deleted_at IS NULL ${activitySinceFilter(since, 'wp.created_at')}
		 UNION ALL
		 SELECT 'wiki_page_edited' AS type, wp.updated_by_id AS actor,
		        'wiki_page' AS entity_type, wp.id AS entity_id,
		        wp.slug AS entity_ref, wp.title AS summary, wp.updated_at AS created_at
		 FROM wiki_pages wp
		 WHERE wp.project_id = ? AND wp.workspace_id = ? AND wp.deleted_at IS NULL
		   AND wp.updated_at != wp.created_at ${activitySinceFilter(since, 'wp.updated_at')}
		 ORDER BY created_at DESC LIMIT ?`,
    )
    .bind(
      projectId,
      ctx.workspaceId,
      ...activitySinceParams(since),
      projectId,
      ctx.workspaceId,
      ...activitySinceParams(since),
      limit,
    )
}

const buildSprintQuery = function buildSprintQuery(
  ctx: ServiceCtx,
  { projectId, since, limit }: z.infer<typeof ListProjectActivitySchema>,
): D1PreparedStatement {
  return ctx.db
    .prepare(
      `SELECT 'sprint_started' AS type, NULL AS actor,
		        'sprint' AS entity_type, s.id AS entity_id,
		        s.name AS entity_ref, 'Sprint started: ' || s.name AS summary,
		        s.start_date AS created_at
		 FROM sprints s
		 WHERE s.project_id = ? AND s.workspace_id = ?
		   AND s.status IN ('active', 'completed') AND s.start_date IS NOT NULL
		   ${activitySinceFilter(since, 's.start_date')}
		 UNION ALL
		 SELECT 'sprint_completed' AS type, NULL AS actor,
		        'sprint' AS entity_type, s.id AS entity_id,
		        s.name AS entity_ref, 'Sprint completed: ' || s.name AS summary,
		        s.updated_at AS created_at
		 FROM sprints s
		 WHERE s.project_id = ? AND s.workspace_id = ? AND s.status = 'completed'
		   ${activitySinceFilter(since, 's.updated_at')}
		 ORDER BY created_at DESC LIMIT ?`,
    )
    .bind(
      projectId,
      ctx.workspaceId,
      ...activitySinceParams(since),
      projectId,
      ctx.workspaceId,
      ...activitySinceParams(since),
      limit,
    )
}

const fetchActivityRows = Effect.fn('fetchActivityRows')(function* (
  ctx: ServiceCtx,
  input: z.infer<typeof ListProjectActivitySchema>,
): Effect.fn.Return<ActivityEvent[], unknown> {
  /*
   * D1 limits compound SELECT to a small number of terms, so we run separate
   * queries per event category and merge/sort in JS.
   */
  const [issues, comments, statusChanges, wikiPages, sprints] = yield* Effect.all(
    [
      Effect.tryPromise({
        catch: identity,
        try: async () => buildIssueCreatedQuery(ctx, input).all<StoredActivityEvent>(),
      }),
      Effect.tryPromise({
        catch: identity,
        try: async () => buildIssueCommentQuery(ctx, input).all<StoredActivityEvent>(),
      }),
      Effect.tryPromise({
        catch: identity,
        try: async () => buildIssueStatusChangeQuery(ctx, input).all<StoredActivityEvent>(),
      }),
      Effect.tryPromise({
        catch: identity,
        try: async () => buildWikiPageQuery(ctx, input).all<StoredActivityEvent>(),
      }),
      Effect.tryPromise({ catch: identity, try: async () => buildSprintQuery(ctx, input).all<StoredActivityEvent>() }),
    ],
    { concurrency: 'unbounded' },
  )
  return [
    ...issues.results,
    ...comments.results,
    ...statusChanges.results,
    ...wikiPages.results,
    ...sprints.results,
  ].map((row) => toActivityEvent(row))
})

export const listProjectActivity = Effect.fn('listProjectActivity')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<ActivityEvent[], unknown> {
  const parsed = ListProjectActivitySchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(z.flattenError(parsed.error)))
  }
  const { projectId, limit } = parsed.data

  const project = yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      ctx.db
        .prepare('SELECT id FROM projects WHERE id = ? AND workspace_id = ?')
        .bind(projectId, ctx.workspaceId)
        .first<{ id: string }>(),
  })
  if (!project) {
    return yield* Effect.fail(new NotFoundError('Project not found'))
  }
  // PROJ-311: a non-admin without a grant can't see the project's activity feed.
  if (
    !isWorkspaceAdmin(ctx.role) &&
    Predicate.isNullish(
      yield* Effect.tryPromise({ catch: identity, try: async () => effectiveProjectRole(ctx, projectId) }),
    )
  ) {
    return yield* Effect.fail(new NotFoundError('Project not found'))
  }

  const all = yield* fetchActivityRows(ctx, parsed.data)
  all.sort((left, right) => right.created_at - left.created_at)
  return Array.take(all, limit)
})
