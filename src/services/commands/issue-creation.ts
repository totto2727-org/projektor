import { Array, Effect, Option, Predicate, Schema, String, identity } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { MAX_BULK_FEEDBACK_COUNT } from '#contracts/feedback-limits.ts'
import { decodeStrictEffectWith } from '#contracts/inputs/common.ts'
import { CreateIssueSchema } from '#contracts/inputs/issues.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { runD1Query } from '#db/reylo.ts'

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
import findDefaultTaskTypeIdQuery from './sql/find-default-task-type-id.sql'
import findTaskTypeIdQuery from './sql/find-task-type-id.sql'
import { resolveStatus } from './task-statuses.ts'
import type { ServiceCtx } from './types.ts'

const FIRST_ANCESTOR_INDEX = 1
const MAX_ISSUE_NESTING_DEPTH = 5

export const validateParent = Effect.fn('validateParent')(function* (
  ctx: ServiceCtx,
  parentId: string,
  issueId?: string,
): Effect.fn.Return<void, NotFoundError | ValidationError> {
  if (Predicate.isNotNullish(issueId) && String.isNonEmpty(issueId) && parentId === issueId) {
    yield* Effect.fail(new ValidationError(validationIssues(['An issue cannot be its own parent'])))
    return
  }

  const { results: chain } = yield* Effect.promise(async () =>
    ctx.db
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
      .all<{ id: string; project_id: string; depth: number }>(),
  )

  const parentRow = Option.getOrUndefined(Array.head(chain))
  if (!parentRow) {
    yield* Effect.fail(new NotFoundError('Parent issue not found'))
    return
  }
  if (!isWorkspaceAdmin(ctx.role) && Predicate.isNullish(yield* effectiveProjectRole(ctx, parentRow.project_id))) {
    yield* Effect.fail(new NotFoundError('Parent issue not found'))
    return
  }

  const ancestors = chain.slice(FIRST_ANCESTOR_INDEX)
  if (
    Predicate.isNotNullish(issueId) &&
    String.isNonEmpty(issueId) &&
    ancestors.some(({ id: ancestorId }) => ancestorId === issueId)
  ) {
    yield* Effect.fail(new ValidationError(validationIssues(['Setting this parent would create a cycle'])))
    return
  }
  if (ancestors.length >= MAX_ISSUE_NESTING_DEPTH) {
    yield* Effect.fail(new ValidationError(validationIssues(['Maximum nesting depth (5) exceeded'])))
  }
})

interface CreatedIssue {
  id: string
  number: number | undefined
}

export const resolveTypeId = async function resolveTypeId(ctx: ServiceCtx, typeId: string): Promise<string> {
  const found = await runD1Query(ctx.db, findTaskTypeIdQuery, { id: typeId, workspaceId: ctx.workspaceId })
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
  const def = await runD1Query(ctx.db, findDefaultTaskTypeIdQuery, { workspaceId: ctx.workspaceId })
  return def?.id
}

type CreateIssueData = typeof CreateIssueSchema.Type

const decodeCreateIssue = Schema.decodeUnknownResult(CreateIssueSchema, {
  errors: 'all',
  onExcessProperty: 'error',
})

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
  readyAt: number | undefined
  now: number
  feedbackIds?: string[]
}>

const buildInsertIssueStatement = function buildInsertIssueStatement(
  ctx: ServiceCtx,
  params: IssueInsertValues,
): D1PreparedStatement {
  const [dorReady, dorMissing] = dorColumns(params.resolvedBody)
  const optionalColumns: [column: string, value: string | number | undefined][] = [
    ['status_id', params.resolvedStatusId],
    ['assignee_id', params.assigneeId],
    ['parent_id', params.parentId],
    ['type_id', params.resolvedTypeId],
    ['author_kind', ctx.authKind],
    ['ready_at', params.readyAt],
  ]
  const presentOptional = optionalColumns.filter(([, value]) => Predicate.isNotNullish(value))
  const columns = [
    'id',
    'workspace_id',
    'project_id',
    'number',
    'title',
    'body',
    'status',
    'status_category',
    'priority',
    'labels',
    'created_by_id',
    'created_at',
    'updated_at',
    'dor_ready',
    'dor_missing',
    ...presentOptional.map(([col]) => col),
  ]
  const selectExprs = [
    '?',
    '?',
    '?',
    '(SELECT COALESCE(MAX(number), 0) + 1 FROM issues WHERE project_id = ?)',
    '?',
    '?',
    '?',
    '?',
    '?',
    '?',
    '?',
    '?',
    '?',
    '?',
    '?',
    ...presentOptional.map(() => '?'),
  ]
  const bindValues: unknown[] = [
    params.id,
    ctx.workspaceId,
    params.projectId,
    params.projectId,
    params.title,
    params.resolvedBody,
    params.resolvedStatusKey,
    params.resolvedStatusCategory ?? '',
    params.priority ?? 'none',
    JSON.stringify(params.labels),
    ctx.userId,
    params.now,
    params.now,
    dorReady,
    dorMissing,
    ...presentOptional.map(([, val]) => val),
  ]
  const { feedbackIds } = params
  const guardSql = feedbackIds
    ? ' WHERE (SELECT COUNT(*) FROM feedback WHERE workspace_id = ? AND project_id = ? AND linked_issue_id IS NULL AND id IN (SELECT value FROM json_each(?))) = ?'
    : ''
  if (feedbackIds) {
    bindValues.push(ctx.workspaceId, params.projectId, JSON.stringify(feedbackIds), feedbackIds.length)
  }

  return ctx.db
    .prepare(`INSERT INTO issues (${columns.join(', ')}) SELECT ${selectExprs.join(', ')}${guardSql} RETURNING number`)
    .bind(...bindValues)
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

const resolveCreateIssueDeps = Effect.fn('resolveCreateIssueDeps')(function* (
  ctx: ServiceCtx,
  data: CreateIssueData,
): Effect.fn.Return<IssueCreationDependencies, unknown> {
  if (isNonEmptyText(data.parentId)) {
    yield* validateParent(ctx, data.parentId)
  }

  const resolvedTypeId = yield* Effect.tryPromise({
    catch: identity,
    try: async () => resolveCreateTypeId(ctx, data.typeId),
  })
  const {
    id: resolvedStatusId,
    key: resolvedStatusKey,
    category: resolvedStatusCategory,
  } = yield* Effect.tryPromise({
    catch: identity,
    try: async () => resolveStatus(ctx, { statusId: data.statusId, legacyStatus: data.status }),
  })
  const { customFields } = data
  const cfWrites = customFields
    ? yield* Effect.tryPromise({
        catch: identity,
        try: async () => validateCustomFields(ctx.db, ctx.workspaceId, customFields),
      })
    : []

  return fieldsInOrder([
    ['resolvedTypeId', resolvedTypeId],
    ['resolvedStatusId', resolvedStatusId],
    ['resolvedStatusKey', resolvedStatusKey],
    ['resolvedStatusCategory', resolvedStatusCategory],
    ['cfWrites', cfWrites],
  ])
})

const parseIssueCreation = Effect.fn('parseIssueCreation')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<CreateIssueData, unknown> {
  const parsed = yield* decodeStrictEffectWith(decodeCreateIssue, raw)
  const projectId = yield* resolveProjectKey(ctx, parsed.projectId)
  const parentId = isNonEmptyText(parsed.parentId)
    ? yield* resolveIssueReference(ctx, parsed.parentId, 'Issue not found')
    : parsed.parentId
  return { ...parsed, projectId, parentId }
})

const authorizeIssueCreation = Effect.fn('authorizeIssueCreation')(function* (
  ctx: ServiceCtx,
  { projectId, assigneeId }: CreateIssueData,
) {
  yield* requireProjectInWorkspace(ctx, projectId)
  yield* requireIssueProjectWrite(ctx, projectId, 'Project not found')
  if (Predicate.isNotNullish(assigneeId) && String.isNonEmpty(assigneeId)) {
    yield* requireWorkspaceMember(ctx, assigneeId)
  }
})

const buildIssueCreationStatements = Effect.fn('buildIssueCreationStatements')(function* (
  ctx: ServiceCtx,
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
    yield* buildActivityInsertStatement(ctx, {
      entityId: id,
      action: 'created',
      requireExistingIssue: Predicate.isNotNullish(feedbackIds),
    }),
  ]

  if (feedbackIds) {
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
  feedbackIds?: string[],
): Effect.fn.Return<CreatedIssue, unknown, SecureRandom.SecureRandom> {
  const data = yield* parseIssueCreation(ctx, raw)
  const { projectId, parentId } = data
  const { title, body, priority, assigneeId, labels } = data

  yield* authorizeIssueCreation(ctx, data)

  const { resolvedTypeId, resolvedStatusId, resolvedStatusKey, resolvedStatusCategory, cfWrites } =
    yield* resolveCreateIssueDeps(ctx, data)

  const id = yield* commandUuid
  const nowTs = now()
  const resolvedBody = body ?? ''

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
    labels: labels ? [...labels] : [],
    parentId,
    resolvedTypeId,
    readyAt: isOpenPastBacklog(resolvedStatusKey, resolvedStatusCategory) ? nowTs : undefined,
    now: nowTs,
    feedbackIds,
  }
  const statements = yield* buildIssueCreationStatements(ctx, { issueValues, cfWrites })

  const results = yield* Effect.promise(async () => ctx.db.batch<{ number?: number }>(statements))
  const number = results[0]?.results?.[0]?.number
  if (feedbackIds && Predicate.isNullish(number)) {
    return yield* Effect.fail(new ConflictError('Feedback already converted or no longer available'))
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

export const createIssueFromFeedback = function createIssueFromFeedback(
  ctx: ServiceCtx,
  input: Readonly<{ projectId: string; title: string; body: string; priority: 'medium' }>,
  feedbackIds: string[],
): Effect.Effect<CreatedIssue, unknown, SecureRandom.SecureRandom> {
  if (
    !feedbackIds.length ||
    feedbackIds.length > MAX_BULK_FEEDBACK_COUNT ||
    new Set(feedbackIds).size !== feedbackIds.length
  ) {
    return Effect.fail(new ValidationError(validationIssues(['Invalid feedback selection'])))
  }
  const { projectId, title, body, priority } = input
  return createIssueInternal(ctx, { projectId, title, body, priority }, feedbackIds)
}
