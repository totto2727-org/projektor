import { and, eq, or, sql } from 'drizzle-orm'
import type { SQLiteUpdateSetSource } from 'drizzle-orm/sqlite-core'
import { String, Array, Iterable, Predicate, Effect, Number, Option } from 'effect'
import { z } from 'zod'

import { MAX_BULK_FEEDBACK_COUNT } from '#contracts/feedback-limits.ts'
import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { AddCommentSchema } from '#contracts/inputs/comments.ts'
import { BooleanQueryParam, IdSchema } from '#contracts/inputs/common.ts'
import {
  CreateIssueSchema,
  GetIssueSchema,
  GetIssuesBatchSchema,
  ListIssuesSchema,
  SearchIssuesInputSchema,
  UpdateIssueSchema,
} from '#contracts/inputs/issues.ts'
import { DEFAULT_PRIORITIZED_ISSUE_LIMIT, MAX_PRIORITIZED_ISSUE_LIMIT } from '#contracts/issue-limits.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { issuePath } from '#contracts/urls.ts'
import { SQL_NULL, SQLITE_TRUE, drizzle, schema } from '#db'
import * as issueQueries from '#services/issues.ts'

import {
  canWriteProject,
  effectiveProjectRole,
  isWorkspaceAdmin,
  requireProjectInWorkspace,
  requireWorkspaceMember,
  visibleProjectPredicate,
  visibleProjectSqlFragment,
} from './access.ts'
import { recordActivity } from './activity.ts'
import { assertAgentSessionAccess } from './agent-identity.ts'
import * as cache from './cache.ts'
import { buildAddCommentInsertStatement } from './comments.ts'
import { buildCustomFieldUpsertStatements, validateCustomFields } from './custom-fields.ts'
import { dorColumns } from './definition-of-ready.ts'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import { isExternallyVerifiableEvidence } from './evidence-classification.ts'
import { buildReleaseClaimsForClosedIssueStatement } from './file-claims.ts'
import {
  buildReleaseLeaseForClosedIssueStatement,
  buildTouchAgentHeartbeatIfLiveStatement,
  isLiveAgentSessionId,
  issueEverHadAgentLease,
  issueHasLiveAgentLease,
  SESSION_TTL_SECONDS,
} from './issue-leases.ts'
import { listLinksForIssue } from './issue-links.ts'
import { resolveIssueIdParam } from './issue-lookup.ts'
import { resolveProjectIdParam, resolveVisibleProjectIdParam } from './projects.ts'
import { deleteR2Keys } from './r2-delete.ts'
import { broadcastWorkspaceEvent } from './realtime.ts'
import { buildCloseIssueReviewTargetsStatement } from './review-targets.ts'
import { resolveStatus } from './task-statuses.ts'
import type { ServiceCtx } from './types.ts'

const REVIEW_BOUNCE_INCREMENT = 1
const FIRST_ANCESTOR_INDEX = 1
const MAX_ISSUE_NESTING_DEPTH = 5
const NO_CHILD_ISSUES = 0
const EMPTY_PAGE_SIZE = 0

const ISSUE_TTL = 300

/*
 * PROJ-870: turns a drizzle-built query into a D1PreparedStatement without executing it, so
 * it can be folded into a caller's own ctx.db.batch() array — same pattern as
 * services/wiki.ts and services/file-claims.ts.
 */
const toD1Statement = function toD1Statement(
  ctx: ServiceCtx,
  query: Readonly<{ sql: string; params: unknown[] }>,
): D1PreparedStatement {
  return ctx.db.prepare(query.sql).bind(...query.params)
}

const issueInWorkspace = function issueInWorkspace(ctx: ServiceCtx, id: string): ReturnType<typeof and> {
  return and(eq(schema.issues.id, id), eq(schema.issues.workspaceId, ctx.workspaceId))
}

const issueLinkEndpoints = function issueLinkEndpoints(id: string): ReturnType<typeof or> {
  return or(eq(schema.issueLinks.sourceIssueId, id), eq(schema.issueLinks.targetIssueId, id))
}

const issueConflictEndpoints = function issueConflictEndpoints(id: string): ReturnType<typeof or> {
  return or(eq(schema.claimConflicts.rejectedIssueId, id), eq(schema.claimConflicts.holdingIssueId, id))
}

const issueAttachmentsInWorkspace = function issueAttachmentsInWorkspace(
  ctx: ServiceCtx,
  id: string,
): ReturnType<typeof and> {
  return and(
    eq(schema.attachments.workspaceId, ctx.workspaceId),
    eq(schema.attachments.entityType, 'issue'),
    eq(schema.attachments.entityId, id),
  )
}

const issueSessionsInWorkspace = function issueSessionsInWorkspace(
  ctx: ServiceCtx,
  id: string,
): ReturnType<typeof and> {
  return and(eq(schema.agentSessions.issueId, id), eq(schema.agentSessions.workspaceId, ctx.workspaceId))
}

const issueChildrenInWorkspace = function issueChildrenInWorkspace(
  ctx: ServiceCtx,
  id: string,
): ReturnType<typeof and> {
  return and(eq(schema.issues.parentId, id), eq(schema.issues.workspaceId, ctx.workspaceId))
}

// Validates a candidate parentId: checks workspace scope, cycle prevention, and depth cap (max 5).
// Creation has no issue ID. Updates pass the existing issue ID.
const validateParent = async function validateParent(
  ctx: ServiceCtx,
  parentId: string,
  issueId?: string,
): Promise<void> {
  if (Predicate.isNotNullish(issueId) && String.isNonEmpty(issueId) && parentId === issueId) {
    throw new ValidationError(validationIssues(['An issue cannot be its own parent'], {}))
  }

  /*
   * PROJ-870: one recursive CTE replaces the parent SELECT plus one SELECT per ancestor
   * level. Row depth 0 is the parent itself (existence + project for the visibility
   * check); depths 1..5 are its ancestors, nearest first, every step workspace-scoped.
   * `depth < 5` stops the recursion at the 5th ancestor — the most the checks below can
   * ever look at, and a hard bound should the stored tree ever contain a cycle.
   */
  const { results: chain } = await ctx.db
    .prepare(
      `WITH RECURSIVE chain(id, parent_id, project_id, depth) AS (
				SELECT id, parent_id, project_id, 0 FROM issues WHERE id = ? AND workspace_id = ?
				UNION ALL
				SELECT i.id, i.parent_id, i.project_id, c.depth + 1
				FROM issues i
				JOIN chain c ON i.id = c.parent_id
				WHERE i.workspace_id = ? AND c.depth < 5
			)
			SELECT id, project_id, depth FROM chain ORDER BY depth ASC`,
    )
    .bind(parentId, ctx.workspaceId, ctx.workspaceId)
    .all<{ id: string; project_id: string; depth: number }>()

  const parentRow = Option.getOrUndefined(Array.head(chain))
  if (!parentRow) {
    throw new NotFoundError('Parent issue not found')
  }
  if (!isWorkspaceAdmin(ctx.role) && Predicate.isNullish(await effectiveProjectRole(ctx, parentRow.project_id))) {
    throw new NotFoundError('Parent issue not found')
  }

  /*
   * Same checks, in the same order, as the old per-level loop: for each ancestor of the
   * parent (nearest first) test for a cycle, then count it and test the cap. So when the
   * issue itself is the 5th ancestor, the cycle error still wins over the depth error.
   * If the parent already has 5 ancestors, the child would be at depth 6 — exceeds the cap.
   */
  Iterable.forEach(chain.slice(FIRST_ANCESTOR_INDEX), ({ id: ancestorId }, index) => {
    if (Predicate.isNotNullish(issueId) && String.isNonEmpty(issueId) && ancestorId === issueId) {
      throw new ValidationError(validationIssues(['Setting this parent would create a cycle'], {}))
    }

    const ancestorCount = Number.increment(index)
    if (ancestorCount >= MAX_ISSUE_NESTING_DEPTH) {
      throw new ValidationError(validationIssues(['Maximum nesting depth (5) exceeded'], {}))
    }
  })
}

type IssueLocation = Pick<issueQueries.IssueRow, 'project_key' | 'number' | 'title'>

const buildIssueUrl = function buildIssueUrl(issue: IssueLocation): string | null {
  return isNonEmptyText(issue.project_key) ? issuePath(issue.project_key, issue.number, issue.title) : null
}

const withIssueUrl = <Row extends IssueLocation>(item: Row): Row & { url: string | null } => ({
  ...item,
  url: buildIssueUrl(item),
})

type IssuePageWithUrls<Page extends { items: unknown[] }> = Omit<Page, 'items'> & {
  items: (Page['items'][number] & { url: string | null })[]
}

type ListedIssuesPage = IssuePageWithUrls<Effect.Success<ReturnType<typeof issueQueries.listIssues>>>
type BatchIssuesPage = IssuePageWithUrls<Effect.Success<ReturnType<typeof issueQueries.getIssuesBatch>>>

export const listIssues = async function listIssues(ctx: ServiceCtx, raw: unknown): Promise<ListedIssuesPage> {
  const result = ListIssuesSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(z.flattenError(result.error))
  }
  const filters = {
    ...result.data,
    projectId: isNonEmptyText(result.data.projectId)
      ? await resolveVisibleProjectIdParam(ctx, result.data.projectId)
      : result.data.projectId,
    parentId: isNonEmptyText(result.data.parentId)
      ? await resolveIssueIdParam(ctx, result.data.parentId)
      : result.data.parentId,
    assignee: result.data.assignee === 'me' ? ctx.userId : result.data.assignee,
  }
  const field = isNonEmptyText(filters.cfKey)
    ? await Effect.runPromise(issueQueries.findIssueCustomField(ctx.db, ctx.workspaceId, filters.cfKey))
    : undefined
  if (isNonEmptyText(filters.cfKey) && !field) {
    throw new ValidationError(validationIssues([`Unknown custom field key: ${filters.cfKey}`], {}))
  }
  const page = await Effect.runPromise(
    issueQueries.listIssues(
      ctx.db,
      ctx.workspaceId,
      {
        ...filters,
        customField: field ? { id: field.id, op: filters.cfOp, value: filters.cfValue } : undefined,
      },
      visibleProjectPredicate(ctx, schema.issues.projectId) ?? undefined,
    ),
  )
  return { ...page, items: page.items.map((item) => withIssueUrl(item)) }
}

/*
 * Digits are bounded: parseInt("9".repeat(400)) is Infinity, which drizzle would happily
 * bind and D1 would reject as a type error — a 500 where a 404 belongs. Anything longer
 * than this isn't a ref, so it falls through to being treated as an id and 404s.
 */
export const { ISSUE_REF_PATTERN } = issueQueries
export { resolveIssueIdParam } from './issue-lookup.ts'

const { computeChildRollup } = issueQueries

/*
 * PROJ-311: an issue is only visible if its project is granted to one of the
 * user's groups (owner/admin bypass). Throw the issue-not-found error rather than a
 * project one so an invisible issue's existence never leaks.
 */
const assertIssueProjectVisible = async function assertIssueProjectVisible(
  ctx: ServiceCtx,
  projectId: string,
): Promise<void> {
  if (isWorkspaceAdmin(ctx.role)) {
    return
  }
  if (Predicate.isNullish(await effectiveProjectRole(ctx, projectId))) {
    throw new NotFoundError('Issue not found')
  }
}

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

const loadIssueExtras = async function loadIssueExtras(ctx: ServiceCtx, issueId: string): Promise<CachedIssueExtras> {
  const key = `issue:${ctx.workspaceId}:${issueId}`
  const cached = await cache.get<Partial<CachedIssueExtras>>(ctx.kv, key)
  if (cached?.rollup && cached.customFields) {
    return fieldsInOrder([
      ['rollup', cached.rollup],
      ['customFields', cached.customFields],
    ])
  }

  const extras: CachedIssueExtras = await Effect.runPromise(
    issueQueries.getIssueExtras(ctx.db, ctx.workspaceId, issueId),
  )
  await cache.set(ctx.kv, key, extras, ISSUE_TTL)
  return extras
}

type IssueDetail = issueQueries.IssueRow &
  CachedIssueExtras & {
    links: Awaited<ReturnType<typeof listLinksForIssue>>
    url: ReturnType<typeof buildIssueUrl>
  }
export const getIssue = async function getIssue(ctx: ServiceCtx, raw: unknown): Promise<IssueDetail> {
  const result = GetIssueSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(z.flattenError(result.error))
  }
  const { id, ref } = result.data

  if (
    (Predicate.isNullish(id) || String.isEmpty(id)) &&
    Predicate.isNotNullish(ref) &&
    String.isNonEmpty(ref) &&
    !ISSUE_REF_PATTERN.test(ref)
  ) {
    throw new ValidationError(validationIssues(['ref must be in format KEY-NUMBER'], {}))
  }
  const issue = await Effect.runPromise(issueQueries.getIssue(ctx.db, ctx.workspaceId, { id, ref }))
  if (!issue) {
    throw new NotFoundError('Issue not found')
  }

  await assertIssueProjectVisible(ctx, issue.project_id)
  const issueId = issue.id

  const { rollup, customFields } = await loadIssueExtras(ctx, issueId)
  const links = await listLinksForIssue(ctx, { issueId })

  return {
    ...issue,
    rollup,
    links,
    customFields,
    url: buildIssueUrl(issue),
  }
}

/*
 * PROJ-931: fetch up to 50 issues in one call, by ref (KEY-NUMBER) and/or id, for agents
 * triaging many issues at once. Refs are resolved to ids first — one query per distinct
 * project key (batching the numbers for that key via inChunks) since a tuple IN
 * (project_id, number) isn't expressible through drizzle's inArray. The resolved ids are
 * then merged with any explicit ids and fetched in one inChunks-batched query, scoped by
 * workspace and project visibility like every other issue read. Shape matches listIssues'
 * items (customFields, no rollup/links) rather than getIssue's full shape, since loading
 * rollup/links per issue here would be an N+1 the batch is meant to avoid.
 */
export const getIssuesBatch = async function getIssuesBatch(ctx: ServiceCtx, raw: unknown): Promise<BatchIssuesPage> {
  const result = GetIssuesBatchSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(z.flattenError(result.error))
  }
  Iterable.forEach(result.data.refs ?? [], (ref) => {
    if (!ISSUE_REF_PATTERN.test(ref)) {
      throw new ValidationError(validationIssues([`Invalid ref: ${ref} (expected KEY-NUMBER)`], {}))
    }
  })
  const page = await Effect.runPromise(
    issueQueries.getIssuesBatch(
      ctx.db,
      ctx.workspaceId,
      result.data,
      visibleProjectPredicate(ctx, schema.issues.projectId) ?? undefined,
    ),
  )
  return { ...page, items: page.items.map((item) => withIssueUrl(item)) }
}

const resolveTypeId = async function resolveTypeId(
  ctx: ServiceCtx,
  typeId: string | null | undefined,
): Promise<string | null> {
  if (Option.isNone(Option.fromNullOr(typeId))) {
    return SQL_NULL
  }
  const orm = drizzle(ctx.db, { schema })
  if (Predicate.isNotNullish(typeId) && String.isNonEmpty(typeId)) {
    const found = await orm
      .select({ id: schema.taskTypes.id })
      .from(schema.taskTypes)
      .where(and(eq(schema.taskTypes.id, typeId), eq(schema.taskTypes.workspaceId, ctx.workspaceId)))
      .get()
    if (!found) {
      throw new ValidationError(validationIssues(['Task type not found in this workspace'], {}))
    }
    return typeId
  }
  const def = await orm
    .select({ id: schema.taskTypes.id })
    .from(schema.taskTypes)
    .where(and(eq(schema.taskTypes.workspaceId, ctx.workspaceId), eq(schema.taskTypes.isDefault, SQLITE_TRUE)))
    .get()
  return def?.id ?? SQL_NULL
}

type CreateIssueData = z.infer<typeof CreateIssueSchema>

type IssueInsertValues = Readonly<{
  id: string
  projectId: string
  title: string
  resolvedBody: string
  resolvedStatusKey: string
  resolvedStatusId: string | null
  resolvedStatusCategory: string | null
  priority: CreateIssueData['priority']
  assigneeId: string | null
  labels: string[]
  parentId: string | null
  resolvedTypeId: string | null
  // PROJ-921: set when the issue is created straight into a ready status.
  readyAt: number | null
  now: number
  feedbackIds?: Readonly<string[]>
}>

/*
 * PROJ-870: build (without executing) the single INSERT that creates the issue row.
 * status_category is bound directly from the category resolveStatus already read (no
 * separate post-insert UPDATE re-looking it up), and RETURNING number hands back the
 * atomically-allocated number without a follow-up SELECT. Kept as a raw ctx.db.prepare
 * (like the pre-PROJ-870 version) since the number subquery isn't expressible through
 * drizzle's insert builder.
 */
const buildInsertIssueStatement = function buildInsertIssueStatement(
  ctx: ServiceCtx,
  params: IssueInsertValues,
): D1PreparedStatement {
  /*
   * Atomic number allocation: the subquery for MAX(number) and the INSERT run as
   * a single SQLite statement, eliminating the read-then-write race that existed
   * when they were two separate operations. The UNIQUE index on (project_id, number)
   * is a hard safety net — see migration 0002_issue_number_unique.sql.
   * The feedback guard runs at the write boundary, not at the earlier display-data read.
   * json_each keeps a 500-item selection to one bound parameter under D1's 100-bind cap.
   */
  return ctx.db
    .prepare(
      `INSERT INTO issues
			   (id, workspace_id, project_id, number, title, body, status, status_id,
			    status_category, priority, assignee_id, labels, parent_id, type_id,
			    created_by_id, author_kind, created_at, updated_at, dor_ready, dor_missing, ready_at)
			 SELECT
			   ?, ?, ?, (SELECT COALESCE(MAX(number), 0) + 1 FROM issues WHERE project_id = ?),
			    ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
       ${
         params.feedbackIds
           ? `WHERE (SELECT COUNT(*) FROM feedback WHERE workspace_id = ? AND project_id = ?
         AND linked_issue_id IS NULL AND id IN (SELECT value FROM json_each(?))) = ?`
           : ''
       }
			 RETURNING number`,
    )
    .bind(
      params.id,
      ctx.workspaceId,
      params.projectId,
      params.projectId,
      params.title,
      params.resolvedBody,
      params.resolvedStatusKey,
      params.resolvedStatusId ?? SQL_NULL,
      params.resolvedStatusCategory ?? '',
      params.priority ?? 'none',
      params.assigneeId ?? SQL_NULL,
      JSON.stringify(params.labels),
      params.parentId ?? SQL_NULL,
      params.resolvedTypeId,
      ctx.userId,
      /*
       * PROJ-396: stamped from the authenticated principal type, not a caller-supplied
       * field — see ServiceCtx.authKind and the issueComments.authorKind precedent (PROJ-328).
       */
      ctx.authKind ?? SQL_NULL,
      params.now,
      params.now,
      ...dorColumns(params.resolvedBody),
      params.readyAt,
      ...(params.feedbackIds
        ? [ctx.workspaceId, params.projectId, JSON.stringify(params.feedbackIds), params.feedbackIds.length]
        : []),
    )
}

const buildFtsInsertStatement = function buildFtsInsertStatement(
  ctx: ServiceCtx,
  issue: IssueInsertValues,
): D1PreparedStatement {
  const { id, title, resolvedBody: body } = issue
  if (Predicate.isNullish(issue.feedbackIds)) {
    return ctx.db
      .prepare('INSERT INTO issues_fts (issue_id, workspace_id, title, body) VALUES (?, ?, ?, ?)')
      .bind(id, ctx.workspaceId, title, body)
  }
  return ctx.db
    .prepare(
      'INSERT INTO issues_fts (issue_id, workspace_id, title, body) SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM issues WHERE id = ? AND workspace_id = ?)',
    )
    .bind(id, ctx.workspaceId, title, body, id, ctx.workspaceId)
}

const now = function now(): number {
  return currentEpochSeconds()
}

/*
 * PROJ-870: build (without executing) an activity-log INSERT identical in shape to
 * recordActivity's, so it can be folded into the caller's own ctx.db.batch() instead of
 * being a separate awaited round trip. recordActivity itself is left unchanged for its
 * other (non-batched) callers (wiki_page, project, group).
 */
const buildActivityInsertStatement = function buildActivityInsertStatement(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  opts: Readonly<{
    entityType: 'issue'
    entityId: string
    action: 'created' | 'updated'
    diff?: Record<string, unknown>
    requireExistingIssue?: boolean
  }>,
): D1PreparedStatement {
  if (opts.requireExistingIssue === true) {
    return ctx.db
      .prepare(`INSERT INTO activity (id,workspace_id,entity_type,entity_id,actor_id,action,diff,created_at)
      SELECT ?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM issues WHERE id=? AND workspace_id=?)`)
      .bind(
        crypto.randomUUID(),
        ctx.workspaceId,
        opts.entityType,
        opts.entityId,
        ctx.userId,
        opts.action,
        opts.diff ? JSON.stringify(opts.diff) : SQL_NULL,
        now(),
        opts.entityId,
        ctx.workspaceId,
      )
  }
  const query = orm
    .insert(schema.activity)
    .values(
      fieldsInOrder([
        ['id', crypto.randomUUID()],
        ['workspaceId', ctx.workspaceId],
        ['entityType', opts.entityType],
        ['entityId', opts.entityId],
        ['actorId', ctx.userId],
        ['action', opts.action],
        ['diff', opts.diff ?? SQL_NULL],
        ['createdAt', now()],
      ]),
    )
    .toSQL()
  return ctx.db.prepare(query.sql).bind(...query.params)
}

interface IssueCreationDependencies {
  resolvedTypeId: string | null
  resolvedStatusId: string | null
  resolvedStatusKey: string
  resolvedStatusCategory: string | null
  cfWrites: Awaited<ReturnType<typeof validateCustomFields>>
}

const resolveCreateIssueDeps = async function resolveCreateIssueDeps(
  ctx: ServiceCtx,
  data: CreateIssueData,
): Promise<IssueCreationDependencies> {
  if (isNonEmptyText(data.parentId)) {
    await validateParent(ctx, data.parentId)
  }

  const resolvedTypeId = await resolveTypeId(ctx, data.typeId)
  const {
    id: resolvedStatusId,
    key: resolvedStatusKey,
    category: resolvedStatusCategory,
  } = await resolveStatus(ctx, data.statusId, data.status)
  const cfWrites = data.customFields ? await validateCustomFields(ctx.db, ctx.workspaceId, data.customFields) : []

  return fieldsInOrder([
    ['resolvedTypeId', resolvedTypeId],
    ['resolvedStatusId', resolvedStatusId],
    ['resolvedStatusKey', resolvedStatusKey],
    ['resolvedStatusCategory', resolvedStatusCategory],
    ['cfWrites', cfWrites],
  ])
}

const requireIssueProjectWrite = async function requireIssueProjectWrite(
  ctx: ServiceCtx,
  projectId: string,
  notFoundMessage: string,
): Promise<void> {
  if (isWorkspaceAdmin(ctx.role)) {
    return
  }
  const role = await effectiveProjectRole(ctx, projectId)
  if (Predicate.isNullish(role)) {
    throw new NotFoundError(notFoundMessage)
  }
  if (!canWriteProject(role)) {
    throw new ForbiddenError('Insufficient permissions')
  }
}

const isDoneState = function isDoneState(category: string | null | undefined, key: string | null | undefined): boolean {
  return category === 'done' || key === 'done'
}

/*
 * PROJ-921: an issue becomes "ready" when it leaves backlog for an open status —
 * todo/ready, or straight into in_progress (PROJ-252: a fast-tracked issue was ready the
 * moment it was picked up, so its lead time equals its cycle time). Going straight from
 * backlog to done or cancelled in one update is NOT a ready transition: that issue never
 * waited to be worked, and used to get ready_at = done_at, a 0s lead time that dragged
 * the median to zero. Issues created in an open non-backlog status are ready from creation.
 */
const isOpenPastBacklog = function isOpenPastBacklog(key: string, category: string | null | undefined): boolean {
  if (key === 'backlog' || key === 'cancelled' || category === 'cancelled') {
    return false
  }
  return !isDoneState(category, key)
}

const parseIssueCreation = async function parseIssueCreation(ctx: ServiceCtx, raw: unknown): Promise<CreateIssueData> {
  const result = CreateIssueSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(z.flattenError(result.error))
  }
  const projectId = await resolveProjectIdParam(ctx, result.data.projectId)
  const parentId = isNonEmptyText(result.data.parentId)
    ? await resolveIssueIdParam(ctx, result.data.parentId)
    : result.data.parentId
  const data = { ...result.data, projectId, parentId }
  return data
}

const authorizeIssueCreation = async function authorizeIssueCreation(
  ctx: ServiceCtx,
  { projectId, assigneeId }: CreateIssueData,
): Promise<void> {
  /*
   * PROJ-389: confirm projectId belongs to this workspace BEFORE the admin-bypass
   * check below, so an owner/admin can't write into another workspace's project.
   */
  await requireProjectInWorkspace(ctx, projectId)

  await requireIssueProjectWrite(ctx, projectId, 'Project not found')

  /*
   * PROJ-785: an assignee must be a member of this workspace — otherwise we'd
   * persist a dangling or wrong-workspace user reference.
   */
  if (Predicate.isNotNullish(assigneeId) && String.isNonEmpty(assigneeId)) {
    await requireWorkspaceMember(ctx, assigneeId)
  }
}

const buildIssueCreationStatements = function buildIssueCreationStatements(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  {
    issueValues,
    cfWrites,
  }: { issueValues: IssueInsertValues; cfWrites: Awaited<ReturnType<typeof validateCustomFields>> },
): D1PreparedStatement[] {
  const { id, projectId, feedbackIds } = issueValues
  const statements: D1PreparedStatement[] = [
    buildInsertIssueStatement(ctx, issueValues),
    buildFtsInsertStatement(ctx, issueValues),
    ...buildCustomFieldUpsertStatements(ctx.db, id, cfWrites),
    buildActivityInsertStatement(ctx, orm, {
      entityType: 'issue',
      entityId: id,
      action: 'created',
      requireExistingIssue: Predicate.isNotNullish(feedbackIds),
    }),
  ]

  if (feedbackIds) {
    // D1 batch is atomic: the guarded issue insert and this link cannot interleave with another conversion.
    // When the guard loses, every dependent write is a no-op and no event is emitted.
    statements.push(
      ctx.db
        .prepare(`UPDATE feedback SET linked_issue_id=?, status='actioned'
      WHERE workspace_id=? AND project_id=? AND id IN (SELECT value FROM json_each(?))
      AND EXISTS (SELECT 1 FROM issues WHERE id=? AND workspace_id=? AND project_id=?)`)
        .bind(id, ctx.workspaceId, projectId, JSON.stringify(feedbackIds), id, ctx.workspaceId, projectId),
    )
  }

  return statements
}

const createIssueInternal = async function createIssueInternal(
  ctx: ServiceCtx,
  raw: unknown,
  feedbackIds?: Readonly<string[]>,
): Promise<CreatedIssue> {
  const data = await parseIssueCreation(ctx, raw)
  const { projectId, parentId } = data
  const { title, body, priority, assigneeId, labels } = data

  await authorizeIssueCreation(ctx, data)

  const { resolvedTypeId, resolvedStatusId, resolvedStatusKey, resolvedStatusCategory, cfWrites } =
    await resolveCreateIssueDeps(ctx, data)

  const id = crypto.randomUUID()
  const nowTs = now()
  const resolvedBody = body ?? ''

  const orm = drizzle(ctx.db, { schema })

  /*
   * PROJ-870: everything below is independent of everything above it having already
   * happened (all validation/resolution reads are done), so the issue INSERT (with its
   * status_category computed inline and its allocated number returned), the FTS mirror
   * insert, the custom-field upserts, and the activity-log insert all go in one
   * ctx.db.batch() — one D1 round trip instead of up to 6 sequential ones.
   */
  const issueValues: IssueInsertValues = {
    id,
    projectId,
    title,
    resolvedBody,
    resolvedStatusKey,
    resolvedStatusId,
    resolvedStatusCategory,
    priority,
    assigneeId: assigneeId ?? SQL_NULL,
    labels: labels ?? [],
    parentId: parentId ?? SQL_NULL,
    resolvedTypeId,
    readyAt: isOpenPastBacklog(resolvedStatusKey, resolvedStatusCategory) ? nowTs : SQL_NULL,
    now: nowTs,
    feedbackIds,
  }
  const statements = buildIssueCreationStatements(ctx, orm, { issueValues, cfWrites })

  const results = await ctx.db.batch<{ number?: number }>(statements)
  const number = results[0]?.results?.[0]?.number
  if (feedbackIds && Predicate.isNullish(number)) {
    throw new ConflictError('Feedback already converted or no longer available')
  }

  if (Predicate.isNotNullish(parentId) && String.isNonEmpty(parentId)) {
    await cache.invalidate(ctx.kv, `issue:${ctx.workspaceId}:${parentId}`)
  }

  await broadcastWorkspaceEvent(ctx, {
    type: 'issue.created',
    projectId: data.projectId,
    data: { id, number, title: data.title, status: resolvedStatusKey },
  })

  return { id, number }
}

export const createIssue = async function createIssue(
  ctx: ServiceCtx,
  raw: unknown,
): ReturnType<typeof createIssueInternal> {
  return createIssueInternal(ctx, raw)
}

/**
 * Internal workflow entry point. Its narrow input excludes parent/custom-field writes that would need their own guard.
 *
 * @param {ServiceCtx} ctx Current workspace and caller credentials.
 * @param {object} input Project, title, body and fixed priority for the issue.
 * @param {Readonly<string[]>} feedbackIds Distinct feedback records to associate with the issue.
 * @returns {ReturnType<typeof createIssueInternal>} The issue created for the selected feedback.
 */
export const createIssueFromFeedback = async function createIssueFromFeedback(
  ctx: ServiceCtx,
  input: Readonly<{ projectId: string; title: string; body: string; priority: 'medium' }>,
  feedbackIds: Readonly<string[]>,
): ReturnType<typeof createIssueInternal> {
  if (
    !feedbackIds.length ||
    feedbackIds.length > MAX_BULK_FEEDBACK_COUNT ||
    new Set(feedbackIds).size !== feedbackIds.length
  ) {
    throw new ValidationError(validationIssues(['Invalid feedback selection'], {}))
  }
  const { projectId, title, body, priority } = input
  return createIssueInternal(ctx, { projectId, title, body, priority }, feedbackIds)
}
interface CreatedIssue {
  id: ReturnType<typeof crypto.randomUUID>
  number: number | undefined
}
type UpdateIssueData = z.infer<typeof UpdateIssueSchema>

type CompletionReport = Readonly<NonNullable<UpdateIssueData['completionReport']>>

interface ExistingIssue {
  id: string
  parentId: string | null
  typeId: string | null
  title: string
  body: string
  status: string
  statusCategory: string | null
  readyAt: number | null
  claimedAt: number | null
  doneAt: number | null
  completionReportAt: number | null
  inReviewAt: number | null
  reviewBounceCount: number
  // PROJ-749: whether the issue's current status is a designated review step.
  statusIsReviewStep: boolean
}

type SetValues = SQLiteUpdateSetSource<typeof schema.issues>

const buildSimpleFields = function buildSimpleFields(data: UpdateIssueData): SetValues {
  const setValues: SetValues = {}
  if (Predicate.isNotNullish(data.title)) {
    setValues.title = data.title
  }
  if (Predicate.isNotNullish(data.body)) {
    setValues.body = data.body
    // PROJ-859: keep the stored definition-of-ready result in step with the body.
    const [dorReady, dorMissing] = dorColumns(data.body)
    setValues.dorReady = dorReady
    setValues.dorMissing = dorMissing
  }
  if (Predicate.isNotNullish(data.priority)) {
    setValues.priority = data.priority
  }
  if ('assigneeId' in data) {
    setValues.assigneeId = data.assigneeId ?? SQL_NULL
  }
  if (Predicate.isNotNullish(data.labels)) {
    setValues.labels = data.labels
  }
  if ('parentId' in data) {
    setValues.parentId = data.parentId ?? SQL_NULL
  }
  return setValues
}

/*
 * PROJ-212: stamp completed_at when an issue first enters a done-category
 * status, clear it when it leaves. We keep the original completion time if
 * the issue was already done and is merely re-saved. Done is detected from
 * either the configured status category or the legacy `status` enum, so it
 * works whether or not the workspace uses custom task statuses.
 */
const buildCompletedAtTransition = function buildCompletedAtTransition(
  existing: ExistingIssue,
  resolvedStatusKey: string,
  newStatusCategory: string | undefined,
): SetValues {
  const wasDone = existing.statusCategory === 'done' || existing.status === 'done'
  const isDone = newStatusCategory === 'done' || resolvedStatusKey === 'done'
  if (isDone && !wasDone) {
    return { completedAt: now() }
  }
  if (!isDone && wasDone) {
    return { completedAt: SQL_NULL }
  }
  return {}
}

/*
 * PROJ-252 flow metrics: stamp ready_at/claimed_at/done_at the first time an issue
 * enters the corresponding state, using the same category-or-legacy-key detection as
 * applyCompletedAtTransition. Unlike completed_at these are write-once — never cleared
 * on re-entry — so lead/cycle time still reflects rework after a reopen. "Ready" isn't
 * its own status_category (backlog and todo share category 'todo'), so it's detected
 * from the legacy `status` key instead: any status other than 'backlog'.
 */
const isClaimedState = function isClaimedState(
  category: string | null | undefined,
  key: string | null | undefined,
  isReviewStep: boolean,
): boolean {
  return category === 'in_progress' || key === 'in_progress' || isReviewStep
}

const isCancelledState = function isCancelledState(
  category: string | null | undefined,
  key: string | null | undefined,
): boolean {
  return category === 'cancelled' || key === 'cancelled'
}

const buildFlowTimestampTransitions = function buildFlowTimestampTransitions(
  existing: ExistingIssue,
  status: Awaited<ReturnType<typeof resolveStatus>>,
): SetValues {
  const setValues: SetValues = {}

  if (!Predicate.isNotNullish(existing.readyAt) && isOpenPastBacklog(status.key, status.category)) {
    setValues.readyAt = now()
  }

  const wasClaimed = isClaimedState(existing.statusCategory, existing.status, existing.statusIsReviewStep)
  const isClaimed = isClaimedState(status.category, status.key, status.isReviewStep)
  if (isClaimed && !wasClaimed && !Predicate.isNotNullish(existing.claimedAt)) {
    setValues.claimedAt = now()
  }

  const wasDone = isDoneState(existing.statusCategory, existing.status)
  const isDone = isDoneState(status.category, status.key)
  if (isDone && !wasDone && !Predicate.isNotNullish(existing.doneAt)) {
    setValues.doneAt = now()
  }

  return setValues
}

/*
 * PROJ-328 (collaboration-shape metrics): stamp in_review_at the first time an issue
 * enters a review status (write-once, same rule as applyFlowTimestampTransitions), and
 * count a bounce every time it leaves review back to non-review, non-done — the "a human
 * sent it back for more work" signal for the human-interventions metric. "Entering
 * review" is detected the same way the review gate (PROJ-292) detects it: isReviewStatusKey,
 * not status_category (there is no dedicated in_review category).
 *
 * PROJ-334: also reports whether this specific transition is a "gate rejection" —
 * in_review -> in_progress, narrower than reviewBounceCount above (which also counts
 * review -> cancelled as a bounce). The factory-health tile wants the literal rework
 * signal the ticket names ("in_review -> in_progress bounces"), not "left review for any
 * reason", so review -> cancelled (the issue was killed, not sent back for more work)
 * must not count here even though it still increments the aggregate.
 */
const buildReviewTransitions = function buildReviewTransitions(
  existing: ExistingIssue,
  transition: Readonly<{
    resolvedStatusKey: string
    newStatusCategory: string | undefined
    newIsReviewStep: boolean
    enteringInReview: boolean
    enteringDone: boolean
  }>,
): { setValues: SetValues; isGateRejection: boolean } {
  const { resolvedStatusKey, newStatusCategory, newIsReviewStep, enteringInReview, enteringDone } = transition
  const setValues: SetValues = {}
  if (enteringInReview && !Predicate.isNotNullish(existing.inReviewAt)) {
    setValues.inReviewAt = now()
  }

  const wasInReview = existing.statusIsReviewStep
  const leavingReviewNotDone = wasInReview && !newIsReviewStep && !enteringDone
  if (leavingReviewNotDone) {
    setValues.reviewBounceCount = existing.reviewBounceCount + REVIEW_BOUNCE_INCREMENT
  }

  const isGateRejection =
    leavingReviewNotDone && (newStatusCategory === 'in_progress' || resolvedStatusKey === 'in_progress')
  return fieldsInOrder([
    ['setValues', setValues],
    ['isGateRejection', isGateRejection],
  ])
}

const assertCompletionReportPresent = function assertCompletionReportPresent(data: UpdateIssueData): void {
  if (!data.completionReport) {
    throw new ValidationError(
      validationIssues([], {
        completionReport: ['summary and verification are required for an agent to enter review (PROJ-254)'],
      }),
    )
  }
}

/*
 * Pure classification of what this status change is entering, shared by the gate
 * (what to enforce) and the completion-report stamp (PROJ-293 — stamp/post only on a
 * real transition, not on any update that happens to carry a completionReport).
 *
 * PROJ-749 (supersedes PROJ-292's /review/i key match): a review step is the status's
 * explicit task_statuses.is_review_step flag. Matching the key let any status merely
 * *named* like a review ("contract_review", "legal_review") acquire the completion-report
 * gate and pollute review flow metrics. Migration 0061 backfilled the flag from the old
 * rule, so existing custom review statuses ("code_review", "peer_review") keep the gate.
 */
const classifyStatusTransition = function classifyStatusTransition(
  existing: ExistingIssue,
  status: Awaited<ReturnType<typeof resolveStatus>>,
): { enteringInReview: boolean; enteringDone: boolean } {
  const wasInReview = existing.statusIsReviewStep
  const enteringInReview = status.isReviewStep && !wasInReview

  const wasDone = existing.statusCategory === 'done' || existing.status === 'done'
  const enteringDone = (status.category === 'done' || status.key === 'done') && !wasDone
  return fieldsInOrder([
    ['enteringInReview', enteringInReview],
    ['enteringDone', enteringDone],
  ])
}

/*
 * PROJ-254/287/289/292, relaxed by PROJ-375: entering review while an agent holds a
 * live lease requires a completion report; the done-report requirement applies only
 * to issues an agent has actually worked, so ordinary human closes (duplicates,
 * won't-fix, chores) aren't blocked. PROJ-375 removed the old hard block on an agent
 * (live lease) transitioning to done — agents can close freely now; see
 * computeNeedsAudit below for the audit-after-the-fact replacement.
 */
const assertReviewGate = async function assertReviewGate(
  ctx: ServiceCtx,
  data: UpdateIssueData,
  existing: ExistingIssue,
  transition: Readonly<{ enteringInReview: boolean; enteringDone: boolean }>,
): Promise<void> {
  const { enteringInReview, enteringDone } = transition
  if (!enteringInReview && !enteringDone) {
    return
  }

  if (enteringInReview) {
    const hasLiveAgentLease = await issueHasLiveAgentLease(ctx, existing.id)
    if (hasLiveAgentLease) {
      assertCompletionReportPresent(data)
    }
  }

  if (enteringDone) {
    const everAgentWorked = await issueEverHadAgentLease(ctx, existing.id)
    if (everAgentWorked && !Predicate.isNotNullish(existing.completionReportAt) && !data.completionReport) {
      throw new ValidationError(
        validationIssues(
          ['A completion report is required before an agent-worked issue can be marked done (PROJ-254)'],
          {},
        ),
      )
    }
  }
}

/*
 * PROJ-375: audit-after-the-fact replacement for the removed done-gate block. Only
 * flags a call that's actually agent-initiated — `isLiveAgentSessionId` checks the
 * session is real and live, not just a self-declared string, so a caller can't get
 * flagged/unflagged by lease state (the bug that started this ticket: an agent that
 * released its lease before closing slipped the old gate unintentionally). A caller
 * can still dodge the flag by omitting agentSessionId entirely — accepted limitation,
 * see the module doc on evidence-classification.ts.
 */
const computeNeedsAudit = async function computeNeedsAudit(ctx: ServiceCtx, data: UpdateIssueData): Promise<boolean> {
  if (!isNonEmptyText(data.agentSessionId)) {
    return false
  }
  if (!(await isLiveAgentSessionId(ctx, data.agentSessionId))) {
    return false
  }
  if (!data.completionReport) {
    return true
  }
  return !isExternallyVerifiableEvidence(data.completionReport.verification)
}

const applyStatusFields = async function applyStatusFields(
  ctx: ServiceCtx,
  data: UpdateIssueData,
  existing: ExistingIssue,
): Promise<{
  setValues: SetValues
  reviewOrDoneTransition: boolean
  gateRejectionStatement: D1PreparedStatement | undefined
  /*
   * PROJ-928: resolved to done/cancelled by category OR legacy key — a workspace with
   * no custom task_statuses row backing this key has category === null (see
   * resolveStatus), so status_category alone would miss the legacy-key case.
   */
  closing: boolean
}> {
  if (Predicate.isNullish(data.status) && !('statusId' in data)) {
    return fieldsInOrder([
      ['setValues', {}],
      ['reviewOrDoneTransition', false],
      ['gateRejectionStatement', undefined],
      ['closing', false],
    ])
  }

  /*
   * PROJ-870: resolveStatus returns the category from the same row lookup that resolves
   * the status id/key, replacing the separate fetchStatusCategory re-query of that id and
   * the COALESCE((SELECT category ...)) subquery that used to sit in the UPDATE.
   */
  const resolved = await resolveStatus(ctx, 'statusId' in data ? data.statusId : undefined, data.status)
  const { id: resolvedStatusId, key: resolvedStatusKey } = resolved
  const newStatusCategory = resolved.category ?? undefined

  const newIsReviewStep = resolved.isReviewStep
  const transition = classifyStatusTransition(existing, resolved)
  await assertReviewGate(ctx, data, existing, transition)

  const setValues: SetValues = {
    // Workspace status keys can extend the legacy enum on the issues column.
    status: sql`${resolvedStatusKey}`,
    statusId: resolvedStatusId,
    statusCategory: resolved.category ?? '',
  }
  if (transition.enteringDone) {
    setValues.needsAudit = await computeNeedsAudit(ctx, data)
  }

  Object.assign(setValues, buildCompletedAtTransition(existing, resolvedStatusKey, newStatusCategory))
  Object.assign(setValues, buildFlowTimestampTransitions(existing, resolved))
  const { setValues: reviewSetValues, isGateRejection } = buildReviewTransitions(existing, {
    resolvedStatusKey,
    newStatusCategory,
    newIsReviewStep,
    enteringInReview: transition.enteringInReview,
    enteringDone: transition.enteringDone,
  })
  Object.assign(setValues, reviewSetValues)
  /*
   * PROJ-334/PROJ-870: recorded as its own event, built here but not executed — folded
   * into the caller's single ctx.db.batch() alongside the issue UPDATE. Batching it
   * (rather than the pre-PROJ-870 stray extra await) is strictly safer than before: the
   * batch is one atomic transaction, so the rejection row and the status change can no
   * longer disagree (either both land or neither does), whereas the old comment's "a
   * stray extra row on a later failure is harmless" was tolerating exactly the gap this
   * closes.
   */
  const gateRejectionStatement = isGateRejection
    ? ctx.db
        .prepare('INSERT INTO issue_gate_rejections (id, workspace_id, issue_id, occurred_at) VALUES (?, ?, ?, ?)')
        .bind(crypto.randomUUID(), ctx.workspaceId, existing.id, now())
    : undefined

  return fieldsInOrder([
    ['setValues', setValues],
    ['reviewOrDoneTransition', transition.enteringInReview || transition.enteringDone],
    ['gateRejectionStatement', gateRejectionStatement],
    [
      'closing',
      isDoneState(newStatusCategory, resolvedStatusKey) || isCancelledState(newStatusCategory, resolvedStatusKey),
    ],
  ])
}

const formatCompletionReportComment = function formatCompletionReportComment(report: CompletionReport): string {
  const lines = [
    '**Completion report**',
    '',
    `**Summary:** ${report.summary}`,
    '',
    `**Verification:** ${report.verification}`,
  ]
  if (isNonEmptyText(report.prLink)) {
    lines.push('', `**PR:** ${report.prLink}`)
  }
  return lines.join('\n')
}

/*
 * The completion report is posted as a comment, so the formatted body has to satisfy the
 * comment body limit. addComment used to enforce that (after the issue UPDATE had already
 * been written); the batched insert doesn't re-validate, so check it here, before the
 * batch, and fail the whole update with a 400 instead of storing an oversize comment.
 */
const completionReportCommentBody = function completionReportCommentBody(report: CompletionReport): string {
  const body = formatCompletionReportComment(report)
  const max = AddCommentSchema.shape.body.maxLength
  if (Predicate.isNotNullish(max) && body.length > max) {
    throw new ValidationError(
      validationIssues([], {
        completionReport: [
          `Completion report is too long: it is posted as a comment, which is limited to ${max} characters (this one formats to ${body.length})`,
        ],
      }),
    )
  }
  return body
}

/*
 * PROJ-571: changing an epic's type away from Epic silently orphans its children
 * from the epic UI/rollups (parentId is untouched, but nothing surfaces the epic
 * view for them anymore). Block it at the service layer so REST and MCP both get
 * the guard, rather than only a frontend confirm dialog.
 */
const assertNotDemotingEpicWithChildren = async function assertNotDemotingEpicWithChildren(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  existing: ExistingIssue,
  newTypeId: string | null,
): Promise<void> {
  if (!isNonEmptyText(existing.typeId) || existing.typeId === newTypeId) {
    return
  }

  const currentType = await orm
    .select({ key: schema.taskTypes.key })
    .from(schema.taskTypes)
    .where(and(eq(schema.taskTypes.id, existing.typeId), eq(schema.taskTypes.workspaceId, ctx.workspaceId)))
    .get()
  if (currentType?.key !== 'epic') {
    return
  }

  const childCount = await orm.$count(
    schema.issues,
    and(eq(schema.issues.parentId, existing.id), eq(schema.issues.workspaceId, ctx.workspaceId)),
  )
  if (childCount > NO_CHILD_ISSUES) {
    throw new ValidationError(
      validationIssues(['Cannot change type: this epic still has child issues — move or remove them first'], {}),
    )
  }
}

const buildUpdateSetValues = async function buildUpdateSetValues(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  data: UpdateIssueData,
  existing: ExistingIssue,
): Promise<{
  setValues: SetValues
  recordCompletionReport: boolean
  gateRejectionStatement: D1PreparedStatement | undefined
  closing: boolean
}> {
  const setValues: SetValues = { updatedAt: now(), ...buildSimpleFields(data) }
  const statusFields = await applyStatusFields(ctx, data, existing)
  Object.assign(setValues, statusFields.setValues)
  const { reviewOrDoneTransition } = statusFields
  if ('typeId' in data) {
    const resolvedTypeId = await resolveTypeId(ctx, data.typeId)
    await assertNotDemotingEpicWithChildren(ctx, orm, existing, resolvedTypeId)
    setValues.typeId = resolvedTypeId
  }
  /*
   * PROJ-293: only stamp/post the report when the issue actually transitions into
   * review or done — a title-only update carrying a completionReport must not
   * pre-stamp completion_report_at (which would later satisfy the human-done gate).
   */
  const recordCompletionReport = Boolean(data.completionReport) && reviewOrDoneTransition
  if (recordCompletionReport) {
    setValues.completionReportAt = now()
  }
  return fieldsInOrder([
    ['setValues', setValues],
    ['recordCompletionReport', recordCompletionReport],
    ['gateRejectionStatement', statusFields.gateRejectionStatement],
    ['closing', statusFields.closing],
  ])
}

/*
 * PROJ-870: build (without executing) the FTS delete+insert pair using title/body already
 * known from the caller (either the new value being written, or the existing row's value
 * fetched alongside `existing` at the top of updateIssue) — no re-SELECT of the row that
 * was just written, unlike the pre-PROJ-870 version.
 */
const buildFtsReindexStatements = function buildFtsReindexStatements(
  ctx: ServiceCtx,
  existing: ExistingIssue,
  data: UpdateIssueData,
): D1PreparedStatement[] {
  return [
    ctx.db.prepare('DELETE FROM issues_fts WHERE issue_id = ? AND workspace_id = ?').bind(existing.id, ctx.workspaceId),
    ctx.db
      .prepare('INSERT INTO issues_fts (issue_id, workspace_id, title, body) VALUES (?, ?, ?, ?)')
      .bind(existing.id, ctx.workspaceId, data.title ?? existing.title, data.body ?? existing.body),
  ]
}

/*
 * PROJ-869: body can be arbitrarily large and is already persisted on the issue row
 * itself and re-indexed into issues_fts on every update — storing it again in `diff`
 * (kept for the activity retention window) is the dominant source of the `activity`
 * table's growth. Record just that body changed, not the text itself; every other field
 * here is a small scalar, so those keep recording the actual (new) value.
 */
const buildUpdateDiffCore = function buildUpdateDiffCore(data: UpdateIssueData): Record<string, unknown> {
  const diff: Record<string, unknown> = {}
  if (Predicate.isNotNullish(data.title)) {
    diff.title = data.title
  }
  if (Predicate.isNotNullish(data.body)) {
    diff.bodyChanged = true
  }
  if (Predicate.isNotNullish(data.status)) {
    diff.status = data.status
  }
  if (Predicate.isNotNullish(data.priority)) {
    diff.priority = data.priority
  }
  if (Predicate.isNotNullish(data.labels)) {
    diff.labels = data.labels
  }
  return diff
}

const buildUpdateDiffRefs = function buildUpdateDiffRefs(data: UpdateIssueData): Record<string, unknown> {
  const diff: Record<string, unknown> = {}
  Iterable.forEach(['statusId', 'assigneeId', 'parentId', 'typeId'] as const, (key) => {
    if (key in data) {
      diff[key] = data[key] ?? null
    }
  })
  if (Predicate.isNotNullish(data.customFields)) {
    diff.customFields = data.customFields
  }
  return diff
}

const invalidateUpdateCaches = async function invalidateUpdateCaches(
  ctx: ServiceCtx,
  data: UpdateIssueData,
  existing: ExistingIssue,
): Promise<void> {
  await cache.invalidate(ctx.kv, `issue:${ctx.workspaceId}:${existing.id}`)

  // Invalidate the old parent's rollup cache
  if (isNonEmptyText(existing.parentId)) {
    await cache.invalidate(ctx.kv, `issue:${ctx.workspaceId}:${existing.parentId}`)
  }
  // If parentId is being changed to a new parent, also invalidate that one
  if ('parentId' in data && isNonEmptyText(data.parentId) && data.parentId !== existing.parentId) {
    await cache.invalidate(ctx.kv, `issue:${ctx.workspaceId}:${data.parentId}`)
  }
}

const parseIssueUpdate = async function parseIssueUpdate(
  ctx: ServiceCtx,
  id: string,
  raw: unknown,
): Promise<UpdateIssueData> {
  const result = UpdateIssueSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(z.flattenError(result.error))
  }
  const data =
    'parentId' in result.data && isNonEmptyText(result.data.parentId)
      ? { ...result.data, parentId: await resolveIssueIdParam(ctx, result.data.parentId) }
      : result.data

  if ('parentId' in data && isNonEmptyText(data.parentId)) {
    await validateParent(ctx, data.parentId, id)
  }
  return data
}

const loadIssueForUpdate = async function loadIssueForUpdate(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  id: string,
): Promise<ExistingIssue & { projectId: string }> {
  const existingRow = await orm
    .select(
      fieldsInOrder([
        ['id', schema.issues.id],
        ['projectId', schema.issues.projectId],
        ['parentId', schema.issues.parentId],
        ['typeId', schema.issues.typeId],
        ['title', schema.issues.title],
        ['body', schema.issues.body],
        ['status', schema.issues.status],
        ['statusCategory', schema.issues.statusCategory],
        ['readyAt', schema.issues.readyAt],
        ['claimedAt', schema.issues.claimedAt],
        ['doneAt', schema.issues.doneAt],
        ['completionReportAt', schema.issues.completionReportAt],
        ['inReviewAt', schema.issues.inReviewAt],
        ['reviewBounceCount', schema.issues.reviewBounceCount],
        ['statusReviewFlag', schema.taskStatuses.isReviewStep],
      ]),
    )
    .from(schema.issues)
    .leftJoin(
      schema.taskStatuses,
      and(eq(schema.taskStatuses.id, schema.issues.statusId), eq(schema.taskStatuses.workspaceId, ctx.workspaceId)),
    )
    .where(issueInWorkspace(ctx, id))
    .get()
  if (!existingRow) {
    throw new NotFoundError('Issue not found')
  }
  // PROJ-749: a status row's flag decides; without one only the built-in "in_review" counts.
  const { statusReviewFlag, ...existingFields } = existingRow
  return {
    ...existingFields,
    statusIsReviewStep: Predicate.isNotNullish(statusReviewFlag)
      ? statusReviewFlag === SQLITE_TRUE
      : existingRow.status === 'in_review',
  }
}

const authorizeIssueUpdate = async function authorizeIssueUpdate(
  ctx: ServiceCtx,
  projectId: string,
  data: UpdateIssueData,
): Promise<void> {
  await requireIssueProjectWrite(ctx, projectId, 'Issue not found')

  if (isNonEmptyText(data.agentSessionId)) {
    await assertAgentSessionAccess(ctx, data.agentSessionId)
  }

  /*
   * PROJ-785: a non-null assigneeId must be a member of this workspace —
   * otherwise we'd persist a dangling or wrong-workspace user reference. `null`
   * (clearing the assignee) and "not provided" (key absent) both skip this.
   */
  if ('assigneeId' in data && isNonEmptyText(data.assigneeId)) {
    await requireWorkspaceMember(ctx, data.assigneeId)
  }
}

const buildIssueUpdateStatements = async function buildIssueUpdateStatements(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  {
    id,
    data,
    existing,
    setValues,
    cfWrites,
    commentId,
    commentNow,
    diff,
    recordCompletionReport,
    gateRejectionStatement,
    closing,
  }: {
    id: string
    data: UpdateIssueData
    existing: ExistingIssue
    setValues: SetValues
    cfWrites: Awaited<ReturnType<typeof validateCustomFields>>
    commentId: string
    commentNow: number
    diff: ReturnType<typeof buildUpdateDiffCore>
    recordCompletionReport: boolean
    gateRejectionStatement: D1PreparedStatement | undefined
    closing: boolean
  },
): Promise<D1PreparedStatement[]> {
  const updateStatement = toD1Statement(
    ctx,
    orm.update(schema.issues).set(setValues).where(issueInWorkspace(ctx, id)).toSQL(),
  )

  const statements: D1PreparedStatement[] = [updateStatement]

  if (Predicate.isNotNullish(data.title) || Predicate.isNotNullish(data.body)) {
    statements.push(...buildFtsReindexStatements(ctx, existing, data))
  }

  statements.push(...buildCustomFieldUpsertStatements(ctx.db, id, cfWrites))

  if (recordCompletionReport && data.completionReport) {
    statements.push(
      buildAddCommentInsertStatement(ctx, orm, {
        id: commentId,
        issueId: id,
        body: completionReportCommentBody(data.completionReport),
        now: commentNow,
      }),
    )
  }

  if (gateRejectionStatement) {
    statements.push(gateRejectionStatement)
  }

  statements.push(
    buildActivityInsertStatement(ctx, orm, {
      action: 'updated',
      diff,
      entityId: id,
      entityType: 'issue',
    }),
  )

  /*
   * PROJ-928: an issue moving to done/cancelled releases its lease and file claims so
   * they don't keep blocking the fleet after the work they were guarding is over — folded
   * into this same batch (PROJ-870 convention) rather than a separate round trip. `closing`
   * is only computed when this update actually carries a status/statusId change (see
   * applyStatusFields' early return), so a title-only save of an already-closed issue
   * never reaches here; re-saving status=done again is a harmless no-op release.
   */
  if (closing) {
    statements.push(
      buildReleaseLeaseForClosedIssueStatement(ctx, id),
      buildReleaseClaimsForClosedIssueStatement(ctx, id),
      buildCloseIssueReviewTargetsStatement(ctx, { issueId: id }),
    )
  }

  /*
   * PROJ-929: a call that carries a live agentSessionId implicitly refreshes that
   * session's heartbeat, same as claim_issue/claim_files/post_message. Folded into this
   * same batch (PROJ-870 convention) rather than a separate round trip; the statement's
   * own WHERE guard (status='active' AND heartbeat > cutoff) makes it a no-op if the
   * session went stale between this check and the batch executing.
   */
  if (isNonEmptyText(data.agentSessionId) && (await isLiveAgentSessionId(ctx, data.agentSessionId))) {
    statements.push(buildTouchAgentHeartbeatIfLiveStatement(ctx, data.agentSessionId))
  }

  return statements
}

export const updateIssue = async function updateIssue(
  ctx: ServiceCtx,
  rawId: string,
  raw: unknown,
): Promise<{ ok: boolean }> {
  const id = await resolveIssueIdParam(ctx, rawId)
  const data = await parseIssueUpdate(ctx, id, raw)
  const orm = drizzle(ctx.db, { schema })

  const existing = await loadIssueForUpdate(ctx, orm, id)
  await authorizeIssueUpdate(ctx, existing.projectId, data)

  const { setValues, recordCompletionReport, gateRejectionStatement, closing } = await buildUpdateSetValues(
    ctx,
    orm,
    data,
    existing,
  )

  /*
   * PROJ-870: custom-field writes are validated (read) before the batch, same as before,
   * but the upserts themselves are now built as statements and folded in below instead of
   * looping one round trip per field.
   */
  const cfWrites =
    data.customFields && Array.isArrayNonEmpty(Object.keys(data.customFields))
      ? await validateCustomFields(ctx.db, ctx.workspaceId, data.customFields)
      : []

  const commentId = crypto.randomUUID()
  const commentNow = now()
  const diff = { ...buildUpdateDiffCore(data), ...buildUpdateDiffRefs(data) }

  /*
   * PROJ-870: the issue UPDATE (status_category included, from resolveStatus), the FTS delete+insert, the custom-field upserts, the completion-report
   * comment insert, the gate-rejection insert, and the activity-log insert are all
   * independent writes derived from data resolved above — fold them into one
   * ctx.db.batch() instead of up to ~10 sequential round trips.
   */
  const statements = await buildIssueUpdateStatements(ctx, orm, {
    id,
    data,
    existing,
    setValues,
    cfWrites,
    commentId,
    commentNow,
    diff,
    recordCompletionReport,
    gateRejectionStatement,
    closing,
  })

  await ctx.db.batch(statements)

  if (recordCompletionReport && data.completionReport) {
    await broadcastWorkspaceEvent(ctx, {
      type: 'comment.created',
      projectId: existing.projectId,
      data: { id: commentId, issueId: id, authorId: ctx.userId },
    })
  }

  await invalidateUpdateCaches(ctx, data, existing)

  const isStatusChange = Predicate.isNotNullish(data.status) || Option.isSome(Option.fromUndefinedOr(data.statusId))
  await broadcastWorkspaceEvent(ctx, {
    type: isStatusChange ? 'issue.status_changed' : 'issue.updated',
    projectId: existing.projectId,
    data: { id, updates: data },
  })

  return { ok: true }
}

const finishIssueDeletion = async function finishIssueDeletion(
  ctx: ServiceCtx,
  { id, affected, parentId }: { id: string; affected: { id: string }[]; parentId: string | null },
): Promise<void> {
  await recordActivity(ctx, { action: 'deleted', entityId: id, entityType: 'issue' })
  const toInvalidate = new Set([id, ...affected.map((result) => result.id)])
  if (isNonEmptyText(parentId)) {
    toInvalidate.add(parentId)
  }
  await Promise.all([...toInvalidate].map((iid) => cache.invalidate(ctx.kv, `issue:${ctx.workspaceId}:${iid}`)))
}

const authorizeIssueDeletion = async function authorizeIssueDeletion(
  ctx: ServiceCtx,
  projectId: string,
): Promise<void> {
  /*
   * PROJ-311: deletion needs admin inside the project — workspace owner/admin bypass
   * groups; everyone else needs a project-admin grant.
   */
  if (!isWorkspaceAdmin(ctx.role)) {
    const projRole = await effectiveProjectRole(ctx, projectId)
    if (projRole !== 'admin') {
      throw new ForbiddenError('Insufficient permissions')
    }
  }
}

export const deleteIssue = async function deleteIssue(ctx: ServiceCtx, rawId: string): Promise<{ ok: boolean }> {
  const id = await resolveIssueIdParam(ctx, rawId)
  const idCheck = IdSchema.safeParse(id)
  if (!idCheck.success) {
    throw new ValidationError(validationIssues(z.flattenError(idCheck.error).formErrors, {}))
  }
  const orm = drizzle(ctx.db, { schema })

  const existing = await orm
    .select({ parentId: schema.issues.parentId, projectId: schema.issues.projectId })
    .from(schema.issues)
    .where(issueInWorkspace(ctx, id))
    .get()
  /*
   * PROJ-922: every dependent-row statement below keys on this id, several without a
   * workspace filter of their own — so the id MUST be proven to be in this workspace
   * first, or an admin of workspace A could wipe workspace B's comments/links/files by
   * passing one of B's issue UUIDs.
   */
  if (!existing) {
    throw new NotFoundError('Issue not found')
  }

  await authorizeIssueDeletion(ctx, existing.projectId)

  /*
   * PROJ-922: D1 does not reliably enforce the FK ON DELETE CASCADE/SET NULL declared in
   * the schema (PROJ-407), so every row that references this issue must be cleaned up
   * explicitly here, in the same batch as the issue row itself — final list from
   * grepping root migrations/ for `REFERENCES issues`, plus two references that
   * exist without a physical FK constraint (issues.parent_id, attachments' polymorphic
   * entity_type/entity_id) but the same dangling-reference risk.
   *
   * R2 objects for "file"-kind attachments hanging directly off this issue
   * (entity_type='issue') are looked up before the batch (their D1 rows are deleted in
   * it) and removed only after the batch commits, so a failed batch never leaves
   * attachment metadata pointing at bytes we already destroyed.
   */
  const fileAttachments = await orm
    .select({ r2Key: schema.attachments.r2Key })
    .from(schema.attachments)
    .where(
      and(
        eq(schema.attachments.workspaceId, ctx.workspaceId),
        eq(schema.attachments.entityType, 'issue'),
        eq(schema.attachments.entityId, id),
        eq(schema.attachments.kind, 'file'),
      ),
    )
  /*
   * Issues whose cached payload mentions this one (link targets/sources, children) —
   * invalidated after the batch so they stop showing a deleted issue.
   */
  const affected = await ctx.db
    .prepare(
      `SELECT target_issue_id AS id FROM issue_links WHERE source_issue_id = ?1
			 UNION SELECT source_issue_id FROM issue_links WHERE target_issue_id = ?1
			 UNION SELECT id FROM issues WHERE parent_id = ?1 AND workspace_id = ?2`,
    )
    .bind(id, ctx.workspaceId)
    .all<{ id: string }>()

  const deleteStatements: D1PreparedStatement[] = [
    toD1Statement(ctx, orm.delete(schema.issues).where(issueInWorkspace(ctx, id)).toSQL()),
    ctx.db.prepare('DELETE FROM issues_fts WHERE issue_id = ? AND workspace_id = ?').bind(id, ctx.workspaceId),
    /* Table share_tokens has no FK at all (0017), so nothing ever removed a deleted issue's
     * public share links. */
    ctx.db.prepare('DELETE FROM share_tokens WHERE issue_id = ? AND workspace_id = ?').bind(id, ctx.workspaceId),
    // ON DELETE CASCADE rows — delete outright.
    toD1Statement(ctx, orm.delete(schema.issueComments).where(eq(schema.issueComments.issueId, id)).toSQL()),
    toD1Statement(ctx, orm.delete(schema.issueLinks).where(issueLinkEndpoints(id)).toSQL()),
    toD1Statement(ctx, orm.delete(schema.customFieldValues).where(eq(schema.customFieldValues.issueId, id)).toSQL()),
    toD1Statement(ctx, orm.delete(schema.issueFileClaims).where(eq(schema.issueFileClaims.issueId, id)).toSQL()),
    toD1Statement(ctx, orm.delete(schema.issueLeases).where(eq(schema.issueLeases.issueId, id)).toSQL()),
    toD1Statement(ctx, orm.delete(schema.claimConflicts).where(issueConflictEndpoints(id)).toSQL()),
    toD1Statement(ctx, orm.delete(schema.wipCapDenials).where(eq(schema.wipCapDenials.issueId, id)).toSQL()),
    toD1Statement(
      ctx,
      orm.delete(schema.issueGateRejections).where(eq(schema.issueGateRejections.issueId, id)).toSQL(),
    ),
    toD1Statement(ctx, orm.delete(schema.attachments).where(issueAttachmentsInWorkspace(ctx, id)).toSQL()),
    // ON DELETE SET NULL rows — null the referencing column instead.
    toD1Statement(
      ctx,
      orm.update(schema.agentSessions).set({ issueId: SQL_NULL }).where(issueSessionsInWorkspace(ctx, id)).toSQL(),
    ),
    ctx.db
      .prepare('UPDATE feedback SET linked_issue_id = NULL WHERE linked_issue_id = ? AND workspace_id = ?')
      .bind(id, ctx.workspaceId),
    /*
     * Not a physically-declared FK (issues.parent_id carries no REFERENCES clause), but
     * the same dangling-reference risk: null child issues' parent_id.
     */
    toD1Statement(
      ctx,
      orm.update(schema.issues).set({ parentId: SQL_NULL }).where(issueChildrenInWorkspace(ctx, id)).toSQL(),
    ),
  ]

  await ctx.db.batch(deleteStatements)

  /*
   * The issue is gone once the batch commits. Bound each storage request, and
   * continue other chunks if one fails so a large issue does not strand every object.
   */
  const r2Keys = fileAttachments.map((attachment) => attachment.r2Key).filter(Boolean)
  await deleteR2Keys(ctx.r2, r2Keys, (error, batch) => {
    hostDiagnostics.error('deleteIssue: R2 cleanup failed', {
      id,
      r2Keys: batch,
      err: globalThis.String(error),
    })
  })

  await finishIssueDeletion(ctx, { id, affected: affected.results, parentId: existing.parentId })

  await broadcastWorkspaceEvent(ctx, { type: 'issue.deleted', projectId: existing.projectId, data: { id } })

  return { ok: true }
}

interface PrioritizedFilters {
  limit: number
  includeBacklog: boolean
  excludeClaimed: boolean
  includeNotReady: boolean
  projectId: string | undefined
}

const prioritizedFlag = function prioritizedFlag(value: unknown, fallback: boolean): boolean {
  const parsed = BooleanQueryParam.safeParse(value)
  return parsed.success ? parsed.data : fallback
}

const parsePrioritizedFilters = function parsePrioritizedFilters(raw: unknown): PrioritizedFilters {
  const input = raw as {
    limit?: unknown
    includeBacklog?: unknown
    excludeClaimed?: unknown
    includeNotReady?: unknown
    projectId?: unknown
  }
  /*
   * PROJ-920: MCP clients may send "5" / "false" (the arg validator allows what the
   * services coerce), so parse like BooleanQueryParam / z.coerce rather than comparing
   * with === true / !== false, which read the string "false" as true.
   */
  const rawLimit = Predicate.isString(input.limit) ? globalThis.Number(input.limit) : input.limit
  const limit =
    Predicate.isNumber(rawLimit) && globalThis.Number.isFinite(rawLimit) && rawLimit > EMPTY_PAGE_SIZE
      ? Math.min(Math.floor(rawLimit), MAX_PRIORITIZED_ISSUE_LIMIT)
      : DEFAULT_PRIORITIZED_ISSUE_LIMIT
  const includeBacklog = prioritizedFlag(input.includeBacklog, true)
  const excludeClaimed = prioritizedFlag(input.excludeClaimed, false)
  const includeNotReady = prioritizedFlag(input.includeNotReady, false)
  const projectId = Predicate.isString(input.projectId) && input.projectId ? input.projectId : undefined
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
    params.push(currentEpochSeconds() - SESSION_TTL_SECONDS)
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

interface ScoredIssue extends PrioritizedIssueFields {
  _score: number
  _score_breakdown: { centrality: number; priority: number; story_points: number }
}

const toPrioritizedIssue = function toPrioritizedIssue(row: PrioritizedRow): ScoredIssue {
  const issue = {
    id: row.id,
    title: row.title,
    status: row.status,
    priority: row.priority,
    project_id: row.project_id,
    number: row.number,
    status_id: row.status_id,
    status_category: row.status_category,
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
      ['missingCriteria', JSON.parse(row.dor_missing ?? '[]') as string[]],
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
export const getPrioritizedIssues = async function getPrioritizedIssues(
  ctx: ServiceCtx,
  raw: unknown,
): Promise<PrioritizedIssues> {
  const parsed = parsePrioritizedFilters(raw)
  const { limit, includeBacklog, excludeClaimed, includeNotReady } = parsed
  const projectId = isNonEmptyText(parsed.projectId)
    ? await resolveVisibleProjectIdParam(ctx, parsed.projectId)
    : parsed.projectId

  await healDefinitionOfReady(ctx)
  const base = { limit, includeBacklog, excludeClaimed, projectId }

  if (includeNotReady) {
    const rows = await queryPrioritized(ctx, { ...base, readyOnly: false })
    if (Array.isArrayEmpty(rows)) {
      return { issues: [] }
    }
    return { issues: rows.map((issue) => toPrioritizedIssue(issue)), droppedNotReady: 0 }
  }

  const ready = await queryPrioritized(ctx, { ...base, readyOnly: true })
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
  const all = await queryPrioritized(ctx, { ...base, readyOnly: false })
  if (Array.isArrayEmpty(all)) {
    return { issues: [] }
  }
  return fieldsInOrder([
    ['issues', all.map((issue) => toPrioritizedIssue(issue))],
    ['droppedNotReady', all[0].not_ready_count],
    ['degraded', true],
  ])
}

export const searchIssues = async function searchIssues(
  ctx: ServiceCtx,
  raw: unknown,
): Promise<issueQueries.IssueSearchRow[]> {
  const result = SearchIssuesInputSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(z.flattenError(result.error))
  }
  const { query, limit } = result.data
  const projectId = isNonEmptyText(result.data.projectId)
    ? await resolveVisibleProjectIdParam(ctx, result.data.projectId)
    : result.data.projectId

  return Effect.runPromise(
    issueQueries.searchIssues(
      ctx.db,
      ctx.workspaceId,
      { query, limit, projectId },
      visibleProjectSqlFragment(ctx, 'i.project_id') ?? undefined,
    ),
  )
}
