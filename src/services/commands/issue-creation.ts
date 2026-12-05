import { BrowserCrypto } from '@effect/platform-browser'
import { and, eq, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core'
import { Effect, Array, Iterable, Number, Option, Predicate, String } from 'effect'
import type { SecureRandom } from 'effect/crypto'
import { z } from 'zod'

import { MAX_BULK_FEEDBACK_COUNT } from '#contracts/feedback-limits.ts'
import { CreateIssueSchema } from '#contracts/inputs/issues.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { drizzle, schema, SQLITE_TRUE } from '#db'

import { effectiveProjectRole, isWorkspaceAdmin, requireProjectInWorkspace, requireWorkspaceMember } from './access.ts'
import * as cache from './cache.ts'
import { commandUuid } from './command-uuid.ts'
import { buildCustomFieldUpsertStatements, validateCustomFields } from './custom-fields.ts'
import { dorColumns } from './definition-of-ready.ts'
import { ConflictError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import { resolveIssueReference } from './issue-lookup.ts'
import {
  buildActivityInsertStatement,
  isOpenPastBacklog,
  now,
  requireIssueProjectWrite,
} from './issue-write-context.ts'
import { resolveProjectKey } from './projects.ts'
import { broadcastWorkspaceEvent } from './realtime.ts'
import { prepareQuery } from './sql.ts'
import { resolveStatus } from './task-statuses.ts'
import type { ServiceCtx } from './types.ts'

const FIRST_ANCESTOR_INDEX = 1
const MAX_ISSUE_NESTING_DEPTH = 5
// Validates a candidate parentId: checks workspace scope, cycle prevention, and depth cap (max 5).
// Creation has no issue ID. Updates pass the existing issue ID.
export const validateParent = async function validateParent(
  ctx: ServiceCtx,
  parentId: string,
  issueId?: string,
): Promise<void> {
  if (Predicate.isNotNullish(issueId) && String.isNonEmpty(issueId) && parentId === issueId) {
    throw new ValidationError(validationIssues(['An issue cannot be its own parent']))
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
      throw new ValidationError(validationIssues(['Setting this parent would create a cycle']))
    }

    const ancestorCount = Number.increment(index)
    if (ancestorCount >= MAX_ISSUE_NESTING_DEPTH) {
      throw new ValidationError(validationIssues(['Maximum nesting depth (5) exceeded']))
    }
  })
}

interface CreatedIssue {
  id: string
  number: number | undefined
}

export const resolveTypeId = async function resolveTypeId(ctx: ServiceCtx, typeId: string): Promise<string> {
  const found = await drizzle(ctx.db, { schema })
    .select({ id: schema.taskTypes.id })
    .from(schema.taskTypes)
    .where(and(eq(schema.taskTypes.id, typeId), eq(schema.taskTypes.workspaceId, ctx.workspaceId)))
    .get()
  if (!found) {
    throw new ValidationError(validationIssues(['Task type not found in this workspace']))
  }
  return found.id
}

const resolveCreateTypeId = async function resolveCreateTypeId(
  ctx: ServiceCtx,
  typeId: string | undefined,
): Promise<string | undefined> {
  if (isNonEmptyText(typeId)) {
    return resolveTypeId(ctx, typeId)
  }
  const def = await drizzle(ctx.db, { schema })
    .select({ id: schema.taskTypes.id })
    .from(schema.taskTypes)
    .where(and(eq(schema.taskTypes.workspaceId, ctx.workspaceId), eq(schema.taskTypes.isDefault, SQLITE_TRUE)))
    .get()
  return def?.id
}

type CreateIssueData = z.infer<typeof CreateIssueSchema>

type IssueInsertValues = Readonly<{
  id: string
  projectId: string
  title: string
  resolvedBody: string
  resolvedStatusKey: string
  resolvedStatusId: string | undefined
  resolvedStatusCategory: string | undefined
  priority: CreateIssueData['priority']
  assigneeId: CreateIssueData['assigneeId']
  labels: string[]
  parentId: CreateIssueData['parentId']
  resolvedTypeId: string | undefined
  // PROJ-921: set when the issue is created straight into a ready status.
  readyAt: number | undefined
  now: number
  feedbackIds?: Readonly<string[]>
}>

const buildInsertIssueStatement = function buildInsertIssueStatement(
  ctx: ServiceCtx,
  params: IssueInsertValues,
): D1PreparedStatement {
  const { issues } = schema
  /*
   * Drizzle's SQLite INSERT SELECT requires every column. List only the columns we write
   * so absent optional fields retain their implicit SQL NULL, while allocating the issue
   * number and checking feedback eligibility in the same statement.
   */
  const [dorReady, dorMissing] = dorColumns(params.resolvedBody)
  const entries: [column: string, value: SQL | string | number | null | undefined][] = [
    [issues.id.name, params.id],
    [issues.workspaceId.name, ctx.workspaceId],
    [issues.projectId.name, params.projectId],
    [
      issues.number.name,
      sql`(SELECT COALESCE(MAX(number), 0) + 1 FROM ${issues} WHERE project_id = ${params.projectId})`,
    ],
    [issues.title.name, params.title],
    [issues.body.name, params.resolvedBody],
    [issues.status.name, params.resolvedStatusKey],
    [issues.statusId.name, params.resolvedStatusId],
    [issues.statusCategory.name, params.resolvedStatusCategory ?? ''],
    [issues.priority.name, params.priority ?? 'none'],
    [issues.assigneeId.name, params.assigneeId],
    [issues.labels.name, JSON.stringify(params.labels)],
    [issues.parentId.name, params.parentId],
    [issues.typeId.name, params.resolvedTypeId],
    [issues.createdById.name, ctx.userId],
    [issues.authorKind.name, ctx.authKind],
    [issues.createdAt.name, params.now],
    [issues.updatedAt.name, params.now],
    [issues.dorReady.name, dorReady],
    [issues.dorMissing.name, dorMissing],
    [issues.readyAt.name, params.readyAt],
  ]
  const present = entries.filter(([, value]) => Predicate.isNotNullish(value))
  const columns = sql.join(
    present.map(([column]) => sql.identifier(column)),
    sql`, `,
  )
  const values = sql.join(
    present.map(([, value]) => sql`${value}`),
    sql`, `,
  )
  const { feedbackIds } = params
  const guard = feedbackIds
    ? sql`WHERE (SELECT COUNT(*) FROM feedback WHERE workspace_id = ${ctx.workspaceId} AND project_id = ${params.projectId}
      AND linked_issue_id IS NULL AND id IN (SELECT value FROM json_each(${JSON.stringify(feedbackIds)}))) = ${feedbackIds.length}`
    : undefined

  return prepareQuery(
    ctx.db,
    new SQLiteSyncDialect().sqlToQuery(
      sql`INSERT INTO ${issues} (${columns}) SELECT ${values} ${guard} RETURNING number`,
    ),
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

interface IssueCreationDependencies {
  resolvedTypeId: string | undefined
  resolvedStatusId: string | undefined
  resolvedStatusKey: string
  resolvedStatusCategory: string | undefined
  cfWrites: Awaited<ReturnType<typeof validateCustomFields>>
}

const resolveCreateIssueDeps = async function resolveCreateIssueDeps(
  ctx: ServiceCtx,
  data: CreateIssueData,
): Promise<IssueCreationDependencies> {
  if (isNonEmptyText(data.parentId)) {
    await validateParent(ctx, data.parentId)
  }

  const resolvedTypeId = await resolveCreateTypeId(ctx, data.typeId)
  const {
    id: resolvedStatusId,
    key: resolvedStatusKey,
    category: resolvedStatusCategory,
  } = await resolveStatus(ctx, { statusId: data.statusId, legacyStatus: data.status })
  const cfWrites = data.customFields ? await validateCustomFields(ctx.db, ctx.workspaceId, data.customFields) : []

  return fieldsInOrder([
    ['resolvedTypeId', resolvedTypeId],
    ['resolvedStatusId', resolvedStatusId],
    ['resolvedStatusKey', resolvedStatusKey],
    ['resolvedStatusCategory', resolvedStatusCategory],
    ['cfWrites', cfWrites],
  ])
}

const parseIssueCreation = Effect.fn('parseIssueCreation')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<CreateIssueData, unknown> {
  const result = CreateIssueSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(z.flattenError(result.error))
  }
  const projectId = yield* resolveProjectKey(ctx, result.data.projectId)
  const parentId = isNonEmptyText(result.data.parentId)
    ? yield* resolveIssueReference(ctx, result.data.parentId, 'Issue not found')
    : result.data.parentId
  const data = { ...result.data, projectId, parentId }
  return data
})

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

const buildIssueCreationStatements = Effect.fn('buildIssueCreationStatements')(function* (
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  {
    issueValues,
    cfWrites,
  }: { issueValues: IssueInsertValues; cfWrites: Awaited<ReturnType<typeof validateCustomFields>> },
): Effect.fn.Return<D1PreparedStatement[], unknown, SecureRandom.SecureRandom> {
  const { id, projectId, feedbackIds } = issueValues
  const statements: D1PreparedStatement[] = [
    buildInsertIssueStatement(ctx, issueValues),
    buildFtsInsertStatement(ctx, issueValues),
    ...buildCustomFieldUpsertStatements(ctx.db, id, cfWrites),
    yield* buildActivityInsertStatement(ctx, orm, {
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
})

const createIssueInternal = Effect.fn('createIssueInternal')(function* (
  ctx: ServiceCtx,
  raw: unknown,
  feedbackIds?: Readonly<string[]>,
): Effect.fn.Return<CreatedIssue, unknown, SecureRandom.SecureRandom> {
  const data = yield* parseIssueCreation(ctx, raw)
  const { projectId, parentId } = data
  const { title, body, priority, assigneeId, labels } = data

  yield* Effect.promise(async () => authorizeIssueCreation(ctx, data))

  const { resolvedTypeId, resolvedStatusId, resolvedStatusKey, resolvedStatusCategory, cfWrites } =
    yield* Effect.promise(async () => resolveCreateIssueDeps(ctx, data))

  const id = yield* commandUuid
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
    assigneeId,
    labels: labels ?? [],
    parentId,
    resolvedTypeId,
    readyAt: isOpenPastBacklog(resolvedStatusKey, resolvedStatusCategory) ? nowTs : undefined,
    now: nowTs,
    feedbackIds,
  }
  const statements = yield* buildIssueCreationStatements(ctx, orm, { issueValues, cfWrites })

  const results = yield* Effect.promise(async () => ctx.db.batch<{ number?: number }>(statements))
  const number = results[0]?.results?.[0]?.number
  if (feedbackIds && Predicate.isNullish(number)) {
    throw new ConflictError('Feedback already converted or no longer available')
  }

  if (Predicate.isNotNullish(parentId) && String.isNonEmpty(parentId)) {
    yield* Effect.promise(async () => cache.invalidate(ctx.kv, `issue:${ctx.workspaceId}:${parentId}`))
  }

  yield* Effect.promise(async () =>
    broadcastWorkspaceEvent(ctx, {
      type: 'issue.created',
      projectId: data.projectId,
      data: { id, number, title: data.title, status: resolvedStatusKey },
    }),
  )

  return { id, number }
}, Effect.uninterruptible)

export const createIssue = function createIssue(ctx: ServiceCtx, raw: unknown): ReturnType<typeof createIssueInternal> {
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
): Promise<CreatedIssue> {
  if (
    !feedbackIds.length ||
    feedbackIds.length > MAX_BULK_FEEDBACK_COUNT ||
    new Set(feedbackIds).size !== feedbackIds.length
  ) {
    throw new ValidationError(validationIssues(['Invalid feedback selection']))
  }
  const { projectId, title, body, priority } = input
  // oxlint-disable-next-line rules/no-effect-runtime-run -- The feedback conversion service awaits the guarded issue and feedback transaction before assembling its result.
  return Effect.runPromise(
    createIssueInternal(ctx, { projectId, title, body, priority }, feedbackIds).pipe(
      Effect.provide(BrowserCrypto.layerSecureRandom),
    ),
  )
}
