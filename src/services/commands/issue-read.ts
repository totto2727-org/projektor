import { Array, Effect, Predicate, Result, Schema, String } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { BooleanQuerySchema, decodeStrictEffectWith } from '#contracts/inputs/common.ts'
import { GetIssueSchema, ListIssuesSchema, SearchIssuesInputSchema } from '#contracts/inputs/issues.ts'
import { DEFAULT_PRIORITIZED_ISSUE_LIMIT, MAX_PRIORITIZED_ISSUE_LIMIT } from '#contracts/issue-limits.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { agentSessionHeartbeatCutoff } from '#contracts/time.ts'
import { issuePath } from '#contracts/urls.ts'
import { SQLITE_TRUE } from '#db'
import { searchIssues as searchIssueRows } from '#services/issue-search.ts'
import type { IssueSearchRow } from '#services/issue-search.ts'
import * as issueQueries from '#services/issues.ts'

import { effectiveProjectRole, isWorkspaceAdmin, visibleProjectPredicate, visibleProjectSqlFragment } from './access.ts'
import * as cache from './cache.ts'
import { dorColumns } from './definition-of-ready.ts'
import { NotFoundError, ValidationError, validationIssues } from './errors.ts'
import { listLinksForIssue } from './issue-links.ts'
import { resolveIssueReference } from './issue-lookup.ts'
import { resolveVisibleProject } from './projects.ts'
import type { ServiceCtx } from './types.ts'

const EMPTY_PAGE_SIZE = 0
const ISSUE_TTL = 300
const { ISSUE_REF_PATTERN } = issueQueries

type IssueLocation = Pick<issueQueries.IssueRow, 'project_key' | 'number' | 'title'>

export const withIssueUrl = <Row extends IssueLocation>(item: Row): Row & { url?: string } => {
  const { project_key, number, title } = item
  return isNonEmptyText(project_key) ? { ...item, url: issuePath(project_key, number, title) } : item
}

type IssuePageWithUrls<Page extends { items: unknown[] }> = Omit<Page, 'items'> & {
  items: (Page['items'][number] & { url?: string })[]
}

type ListedIssuesPage = IssuePageWithUrls<Effect.Success<ReturnType<typeof issueQueries.listIssues>>>

export type BatchIssuesPage = IssuePageWithUrls<Effect.Success<ReturnType<typeof issueQueries.getIssuesBatch>>>

const decodeListIssues = Schema.decodeUnknownResult(ListIssuesSchema, { onExcessProperty: 'error' })
const decodeGetIssue = Schema.decodeUnknownResult(GetIssueSchema, { onExcessProperty: 'error' })
const decodeSearchIssues = Schema.decodeUnknownResult(SearchIssuesInputSchema, { onExcessProperty: 'error' })
const decodeBooleanQuery = Schema.decodeUnknownResult(BooleanQuerySchema)

export const listIssues = Effect.fn('listIssues')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<ListedIssuesPage, unknown, SecureRandom.SecureRandom> {
  const parsed = yield* decodeStrictEffectWith(decodeListIssues, raw)
  const filters = {
    ...parsed,
    projectId: isNonEmptyText(parsed.projectId)
      ? yield* resolveVisibleProject(ctx, parsed.projectId)
      : parsed.projectId,
    parentId: isNonEmptyText(parsed.parentId)
      ? yield* resolveIssueReference(ctx, parsed.parentId, 'Issue not found')
      : parsed.parentId,
    assignee: parsed.assignee === 'me' ? ctx.userId : parsed.assignee,
  }
  const field = isNonEmptyText(filters.cfKey)
    ? yield* issueQueries.findIssueCustomField(ctx.db, ctx.workspaceId, filters.cfKey)
    : undefined
  if (isNonEmptyText(filters.cfKey) && !field) {
    return yield* Effect.fail(new ValidationError(validationIssues([`Unknown custom field key: ${filters.cfKey}`])))
  }
  const page = yield* issueQueries.listIssues(ctx.db, ctx.workspaceId, {
    ...filters,
    customField: field ? { id: field.id, op: filters.cfOp, value: filters.cfValue } : undefined,
    visibility: visibleProjectPredicate(ctx, 'issues.project_id'),
  })
  return { ...page, items: page.items.map((item) => withIssueUrl(item)) }
})

const { computeChildRollup } = issueQueries

/*
 * PROJ-311: an issue is only visible if its project is granted to one of the
 * user's groups (owner/admin bypass). Throw the issue-not-found error rather than a
 * project one so an invisible issue's existence never leaks.
 */
const assertIssueProjectVisible = Effect.fn('assertIssueProjectVisible')(function* (
  ctx: ServiceCtx,
  projectId: string,
): Effect.fn.Return<void, NotFoundError> {
  if (isWorkspaceAdmin(ctx.role)) {
    return
  }
  if (Predicate.isNullish(yield* effectiveProjectRole(ctx, projectId))) {
    yield* Effect.fail(new NotFoundError('Issue not found'))
  }
})

/*
 * PROJ-863: what the KV cache holds for an issue — only data owned by the issue itself
 * and invalidated by its own writes (child rollup via the parent invalidation, custom
 * field values via the issue update). Everything that embeds OTHER entities — linked
 * issues' titles/statuses, status/type names, project key, sprint — is read live on
 * every request (the row fetch is one joined query, links one more), so renaming or
 * deleting those can never leave a stale copy behind. Entries written in the old
 * full-payload shape still carry these two keys, so they stay readable.
 */
interface CachedIssueExtras {
  rollup: ReturnType<typeof computeChildRollup>
  customFields: unknown[]
}

const loadIssueExtras = Effect.fn('loadIssueExtras')(function* (ctx: ServiceCtx, issueId: string) {
  const key = `issue:${ctx.workspaceId}:${issueId}`
  const cached = yield* Effect.promise(async () => cache.get<Partial<CachedIssueExtras>>(ctx.kv, key))
  if (cached?.rollup && cached.customFields) {
    return fieldsInOrder([
      ['rollup', cached.rollup],
      ['customFields', cached.customFields],
    ])
  }

  const extras: CachedIssueExtras = yield* issueQueries.getIssueExtras(ctx.db, ctx.workspaceId, issueId)
  yield* Effect.promise(async () => cache.set(ctx.kv, key, { value: extras, ttlSeconds: ISSUE_TTL }))
  return extras
})

type IssueDetail = issueQueries.IssueRow &
  CachedIssueExtras & {
    links: Effect.Success<ReturnType<typeof listLinksForIssue>>
    url?: string
  }

export const getIssue = Effect.fn('getIssue')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<IssueDetail, unknown> {
  const { id, ref } = yield* decodeStrictEffectWith(decodeGetIssue, raw)

  if (
    (Predicate.isNullish(id) || String.isEmpty(id)) &&
    Predicate.isNotNullish(ref) &&
    String.isNonEmpty(ref) &&
    !ISSUE_REF_PATTERN.test(ref)
  ) {
    return yield* Effect.fail(new ValidationError(validationIssues(['ref must be in format KEY-NUMBER'])))
  }
  const issue = yield* issueQueries.getIssue(ctx.db, ctx.workspaceId, { id, ref })
  if (!issue) {
    return yield* Effect.fail(new NotFoundError('Issue not found'))
  }

  yield* assertIssueProjectVisible(ctx, issue.project_id)
  const issueId = issue.id

  const { rollup, customFields } = yield* loadIssueExtras(ctx, issueId)
  const links = yield* listLinksForIssue(ctx, { issueId })

  return withIssueUrl({
    ...issue,
    rollup,
    links,
    customFields,
  })
})

interface PrioritizedFilters {
  limit: number
  includeBacklog: boolean
  excludeClaimed: boolean
  includeNotReady: boolean
  projectId: string | undefined
}

const prioritizedFlag = function prioritizedFlag(value: unknown, fallback: boolean): boolean {
  const parsed = decodeBooleanQuery(value)
  return Result.isSuccess(parsed) ? parsed.success : fallback
}

const prioritizedInputSchema = Schema.Struct({
  limit: Schema.optionalKey(Schema.Unknown),
  includeBacklog: Schema.optionalKey(Schema.Unknown),
  excludeClaimed: Schema.optionalKey(Schema.Unknown),
  includeNotReady: Schema.optionalKey(Schema.Unknown),
  projectId: Schema.optionalKey(Schema.Unknown),
})
const decodePrioritizedInput = Schema.decodeUnknownResult(prioritizedInputSchema)

const parsePrioritizedFilters = function parsePrioritizedFilters(raw: unknown): PrioritizedFilters {
  const decoded = Predicate.isObject(raw) ? decodePrioritizedInput(raw) : undefined
  const input = decoded && Result.isSuccess(decoded) ? decoded.success : undefined
  /*
   * PROJ-920: MCP clients may send "5" / "false" (the arg validator allows what the
   * services coerce), so parse like BooleanQueryParam / z.coerce rather than comparing
   * with === true / !== false, which read the string "false" as true.
   */
  const rawLimit = Predicate.isString(input?.limit) ? globalThis.Number(input.limit) : input?.limit
  const limit =
    Predicate.isNumber(rawLimit) && globalThis.Number.isFinite(rawLimit) && rawLimit > EMPTY_PAGE_SIZE
      ? Math.min(Math.floor(rawLimit), MAX_PRIORITIZED_ISSUE_LIMIT)
      : DEFAULT_PRIORITIZED_ISSUE_LIMIT
  const includeBacklog = prioritizedFlag(input?.includeBacklog, true)
  const excludeClaimed = prioritizedFlag(input?.excludeClaimed, false)
  const includeNotReady = prioritizedFlag(input?.includeNotReady, false)
  const projectId = isNonEmptyText(input?.projectId) ? input.projectId : undefined
  return fieldsInOrder([
    ['limit', limit],
    ['includeBacklog', includeBacklog],
    ['excludeClaimed', excludeClaimed],
    ['includeNotReady', includeNotReady],
    ['projectId', projectId],
  ])
}

/*
 * PROJ-859: fill in dor_ready/dor_missing for rows written before migration 0058.
 * One-time per row (writes keep the columns current afterwards), in bounded batches so
 * a large workspace heals over a few calls instead of one huge request. Steady state
 * is a single indexed SELECT that returns nothing.
 */
const DOR_HEAL_BATCH = 200

const DOR_HEAL_MAX_BATCHES = 5

const DOR_HEAL_BATCHES_PER_STEP = 1

const healDefinitionOfReady = async function healDefinitionOfReady(
  ctx: ServiceCtx,
  batchesRemaining = DOR_HEAL_MAX_BATCHES,
): Promise<void> {
  const { results: rows } = await ctx.db
    .prepare('SELECT id, body FROM issues WHERE workspace_id = ? AND dor_ready IS NULL LIMIT ?')
    .bind(ctx.workspaceId, DOR_HEAL_BATCH)
    .all<{ id: string; body: string | null }>()
  if (Array.isArrayEmpty(rows)) {
    return
  }
  await ctx.db.batch(
    rows.map((row) =>
      ctx.db
        .prepare('UPDATE issues SET dor_ready = ?, dor_missing = ? WHERE id = ? AND workspace_id = ?')
        .bind(...dorColumns(row.body), row.id, ctx.workspaceId),
    ),
  )
  if (rows.length === DOR_HEAL_BATCH && batchesRemaining > DOR_HEAL_BATCHES_PER_STEP) {
    await healDefinitionOfReady(ctx, batchesRemaining - DOR_HEAL_BATCHES_PER_STEP)
  }
}

interface PrioritizedIssueFields {
  id: string
  title: string
  status: string
  priority: string
  project_id: string
  number: number
  status_id: string | null
  status_category: string | null
}

interface PrioritizedRow extends PrioritizedIssueFields {
  dor_ready: number | null
  dor_missing: string | null
  centrality: number
  priority_score: number
  story_points: number
  score: number
  not_ready_count: number
}

/**
 * PROJ-859: candidate selection AND ranking in one SQL statement.
 *
 * Same composite as before — 0.4·centrality + 0.4·priority/4 + 0.2·(1/story points),
 * centrality = in-degree / max in-degree over the open set — but computed by SQLite
 * with window functions, so the Worker only ever receives `limit` rows and no bodies.
 * The window aggregates (max in-degree, not-ready count) run over the full open set
 * BEFORE the ready filter, exactly as the old in-memory version scored everything and
 * filtered afterwards. Ties break on insertion order (rowid).
 *
 * @param {ServiceCtx} ctx Current workspace and project visibility.
 * @param {object} opts Result limit and candidate filters.
 * @returns {Promise<PrioritizedRow[]>} Ranked candidates up to the requested limit.
 */
const queryPrioritized = async function queryPrioritized(
  ctx: ServiceCtx,
  opts: {
    limit: number
    includeBacklog: boolean
    excludeClaimed: boolean
    projectId: string | undefined
    readyOnly: boolean
  },
): Promise<PrioritizedRow[]> {
  const where: string[] = [
    'i.workspace_id = ?',
    `((i.status_id IS NULL AND i.status NOT IN ('done', 'cancelled'))
		  OR (i.status_id IS NOT NULL AND ts.category NOT IN ('done', 'cancelled')))`,
  ]
  const params: unknown[] = [ctx.workspaceId]
  if (isNonEmptyText(opts.projectId)) {
    where.push('i.project_id = ?')
    params.push(opts.projectId)
  }
  // PROJ-311: only prioritize issues in projects the user can see.
  const visible = visibleProjectSqlFragment(ctx, 'i.project_id')
  if (visible) {
    where.push(visible.sql)
    params.push(...visible.params)
  }
  if (!opts.includeBacklog) {
    where.push("i.status != 'backlog'")
  }
  // PROJ-184: skip issues held by a live lease.
  if (opts.excludeClaimed) {
    where.push(`NOT EXISTS (
			SELECT 1 FROM issue_leases l JOIN agent_sessions s ON s.id = l.agent_session_id
			WHERE l.workspace_id = i.workspace_id AND l.issue_id = i.id AND l.released_at IS NULL
			  AND s.status = 'active' AND s.last_heartbeat_at > ?)`)
    params.push(agentSessionHeartbeatCutoff())
  }

  const sqlText = `
		WITH open AS (
			SELECT i.id, i.title, i.status, i.priority, i.project_id, i.number, i.status_id,
			       ts.category AS status_category, i.dor_ready, i.dor_missing, i.rowid AS rid,
			       (SELECT COUNT(*) FROM issue_links l
			         WHERE l.workspace_id = i.workspace_id AND l.target_issue_id = i.id) AS indeg,
			       (SELECT CAST(v.value AS REAL) FROM custom_field_values v
			          JOIN custom_field_definitions d ON d.id = v.field_id
			         WHERE v.issue_id = i.id AND CAST(v.value AS REAL) > 0
			           AND (d.key LIKE '%story%' OR d.key LIKE '%point%'
			                OR d.label LIKE '%story%' OR d.label LIKE '%point%')
			         ORDER BY v.rowid DESC LIMIT 1) AS sp
			  FROM issues i
			  LEFT JOIN task_statuses ts ON ts.id = i.status_id
			 WHERE ${where.join(' AND ')}
		),
		scored AS (
			SELECT *,
			       CAST(indeg AS REAL) / MAX(MAX(indeg) OVER (), 1) AS centrality,
			       (CASE priority WHEN 'urgent' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2
			                      WHEN 'low' THEN 1 ELSE 0 END) / 4.0 AS priority_score,
			       COALESCE(sp, 1) AS story_points,
			       SUM(CASE WHEN dor_ready = 0 THEN 1 ELSE 0 END) OVER () AS not_ready_count
			  FROM open
		)
		SELECT *, 0.4 * centrality + 0.4 * priority_score + 0.2 * (1.0 / story_points) AS score
		  FROM scored
		 ${opts.readyOnly ? 'WHERE dor_ready = 1' : ''}
		 ORDER BY score DESC, rid ASC
		 LIMIT ?`
  params.push(opts.limit)

  const { results } = await ctx.db
    .prepare(sqlText)
    .bind(...params)
    .all<PrioritizedRow>()
  return results
}

interface ScoredIssue extends Omit<PrioritizedIssueFields, 'status_id' | 'status_category'> {
  status_id?: string
  status_category?: string
  _score: number
  _score_breakdown: { centrality: number; priority: number; story_points: number }
}

const missingCriteriaSchema = Schema.fromJsonString(Schema.Array(Schema.String))
const decodeMissingCriteria = Schema.decodeResult(missingCriteriaSchema)

const toPrioritizedIssue = function toPrioritizedIssue(row: PrioritizedRow): ScoredIssue {
  const issue = {
    id: row.id,
    title: row.title,
    status: row.status,
    priority: row.priority,
    project_id: row.project_id,
    number: row.number,
    ...(Predicate.isNotNullish(row.status_id) ? { status_id: row.status_id } : undefined),
    ...(Predicate.isNotNullish(row.status_category) ? { status_category: row.status_category } : undefined),
    _score: row.score,
    _score_breakdown: {
      centrality: row.centrality,
      priority: row.priority_score,
      story_points: row.story_points,
    },
  }
  if (row.dor_ready === SQLITE_TRUE) {
    return issue
  }
  return {
    ...issue,
    ...fieldsInOrder([
      ['needsGrooming', true as const],
      ['missingCriteria', [...Result.getOrThrow(decodeMissingCriteria(row.dor_missing ?? '[]'))]],
    ]),
  }
}

type PrioritizedIssues =
  | { issues: never[]; droppedNotReady?: undefined }
  | { issues: ScoredIssue[]; droppedNotReady: number }

/*
 * PROJ-253: definition-of-ready gate. By default, issues missing acceptance
 * criteria/scope are dropped from "what should I work on next?" — an agent that
 * claims one is set up to guess. includeNotReady surfaces them anyway, annotated
 * with what's missing, for grooming.
 */
export const getPrioritizedIssues = Effect.fn('getPrioritizedIssues')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<PrioritizedIssues, unknown, SecureRandom.SecureRandom> {
  const parsed = parsePrioritizedFilters(raw)
  const { limit, includeBacklog, excludeClaimed, includeNotReady } = parsed
  const projectId = isNonEmptyText(parsed.projectId)
    ? yield* resolveVisibleProject(ctx, parsed.projectId)
    : parsed.projectId

  yield* Effect.promise(async () => healDefinitionOfReady(ctx))
  const base = { limit, includeBacklog, excludeClaimed, projectId }

  if (includeNotReady) {
    const rows = yield* Effect.promise(async () => queryPrioritized(ctx, { ...base, readyOnly: false }))
    if (Array.isArrayEmpty(rows)) {
      return { issues: [] }
    }
    return { issues: rows.map((issue) => toPrioritizedIssue(issue)), droppedNotReady: 0 }
  }

  const ready = yield* Effect.promise(async () => queryPrioritized(ctx, { ...base, readyOnly: true }))
  /*
   * PROJ-291: don't SILENTLY drop not-ready issues — surface the count so a caller
   * seeing few results knows to groom (or re-query with includeNotReady).
   */
  if (Array.isArrayNonEmpty(ready)) {
    return fieldsInOrder([
      ['issues', ready.map((issue) => toPrioritizedIssue(issue))],
      ['droppedNotReady', ready[0].not_ready_count],
    ])
  }

  /*
   * Nothing ready: return the ranked not-ready list, flagged, rather than an empty
   * array that reads as "no open work".
   */
  const all = yield* Effect.promise(async () => queryPrioritized(ctx, { ...base, readyOnly: false }))
  if (Array.isArrayEmpty(all)) {
    return { issues: [] }
  }
  return fieldsInOrder([
    ['issues', all.map((issue) => toPrioritizedIssue(issue))],
    ['droppedNotReady', all[0].not_ready_count],
    ['degraded', true],
  ])
})

export const searchIssues = Effect.fn('searchIssues')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<IssueSearchRow[], unknown, SecureRandom.SecureRandom> {
  const parsed = yield* decodeStrictEffectWith(decodeSearchIssues, raw)
  const { query, limit } = parsed
  const projectId = isNonEmptyText(parsed.projectId)
    ? yield* resolveVisibleProject(ctx, parsed.projectId)
    : parsed.projectId

  return yield* searchIssueRows(ctx.db, ctx.workspaceId, {
    query,
    limit,
    projectId,
    visibility: visibleProjectSqlFragment(ctx, 'i.project_id'),
  })
})
