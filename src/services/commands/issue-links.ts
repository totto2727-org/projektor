import { Effect, Predicate, Schema } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { decodeStrictEffectWith } from '#contracts/inputs/common.ts'
import { CreateIssueLinkSchema, DeleteIssueLinkSchema, ListIssueLinksSchema } from '#contracts/inputs/issues.ts'
import type { LinkTypeStoredEnum } from '#contracts/inputs/issues.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { d1Commands } from '#db/reylo.ts'
import { listLinksForIssue as queryLinks } from '#services/issue-links.ts'

import { canWriteProject, effectiveProjectRole, isWorkspaceAdmin, visibleProjectPredicate } from './access.ts'
import * as cache from './cache.ts'
import { commandUuid } from './command-uuid.ts'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import { resolveIssueReference } from './issue-lookup.ts'
import deleteIssueLinkQuery from './sql/delete-issue-link.sql'
import findIssueLinkByIdQuery from './sql/find-issue-link-by-id.sql'
import findIssueLinkDuplicateQuery from './sql/find-issue-link-duplicate.sql'
import findIssueProjectQuery from './sql/find-issue-project.sql'
import insertIssueLinkQuery from './sql/insert-issue-link.sql'
import listIssueProjectsByIdsQuery from './sql/list-issue-projects-by-ids.sql'
import type { ServiceCtx } from './types.ts'

const requireIssueProjectWrite = Effect.fn('requireIssueProjectWrite')(function* (
  ctx: ServiceCtx,
  projectId: string,
  notFoundLabel: string,
): Effect.fn.Return<void, ForbiddenError | NotFoundError> {
  if (isWorkspaceAdmin(ctx.role)) {
    return
  }
  const role = yield* effectiveProjectRole(ctx, projectId)
  if (Predicate.isNullish(role)) {
    yield* Effect.fail(new NotFoundError(notFoundLabel))
    return
  }
  if (!canWriteProject(role)) {
    yield* Effect.fail(new ForbiddenError('Insufficient permissions'))
  }
})

type StoredLinkType = typeof LinkTypeStoredEnum.Type

const decodeCreateIssueLink = Schema.decodeUnknownResult(CreateIssueLinkSchema, { onExcessProperty: 'error' })
const decodeDeleteIssueLink = Schema.decodeUnknownResult(DeleteIssueLinkSchema, { onExcessProperty: 'error' })
const decodeListIssueLinks = Schema.decodeUnknownResult(ListIssueLinksSchema, { onExcessProperty: 'error' })

const canonicalize = function canonicalize(
  source: string,
  target: string,
  type: (typeof CreateIssueLinkSchema.Type)['type'],
): Effect.Effect<{ source: string; target: string; type: StoredLinkType }, ValidationError> {
  if (source === target) {
    return Effect.fail(new ValidationError(validationIssues(['An issue cannot link to itself'])))
  }
  if (type === 'blocked_by') {
    return Effect.succeed({ source: target, target: source, type: 'blocks' })
  }
  if (type === 'relates_to' || type === 'duplicates') {
    const [firstId, secondId] = source < target ? [source, target] : [target, source]
    return Effect.succeed({ source: firstId, target: secondId, type })
  }
  return Effect.succeed({ source, target, type })
}

const requireWritableLinkEndpoints = Effect.fn('requireWritableLinkEndpoints')(function* (
  ctx: ServiceCtx,
  canon: Effect.Success<ReturnType<typeof canonicalize>>,
): Effect.fn.Return<void, ForbiddenError | NotFoundError> {
  const commands = d1Commands(ctx.db)
  const [src, tgt] = yield* Effect.all([
    commands.run(findIssueProjectQuery, { issueId: canon.source, workspaceId: ctx.workspaceId }),
    commands.run(findIssueProjectQuery, { issueId: canon.target, workspaceId: ctx.workspaceId }),
  ])
  if (!src) {
    yield* Effect.fail(new NotFoundError('Source issue not found'))
    return
  }
  if (!tgt) {
    yield* Effect.fail(new NotFoundError('Target issue not found'))
    return
  }
  yield* requireIssueProjectWrite(ctx, src.projectId, 'Source issue not found')
  yield* requireIssueProjectWrite(ctx, tgt.projectId, 'Target issue not found')
})

export const createLink = Effect.fn('createLink')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<{ id: string }, unknown, SecureRandom.SecureRandom> {
  if (ctx.role === 'viewer') {
    return yield* Effect.fail(new ForbiddenError('Insufficient permissions'))
  }
  const data = yield* decodeStrictEffectWith(decodeCreateIssueLink, raw)
  const sourceIssueId = yield* resolveIssueReference(ctx, data.sourceIssueId, 'Source issue not found')
  const targetIssueId = yield* resolveIssueReference(ctx, data.targetIssueId, 'Target issue not found')

  const canon = yield* canonicalize(sourceIssueId, targetIssueId, data.type)
  yield* requireWritableLinkEndpoints(ctx, canon)

  const commands = d1Commands(ctx.db)
  const existing = yield* commands.run(findIssueLinkDuplicateQuery, {
    sourceIssueId: canon.source,
    targetIssueId: canon.target,
    type: canon.type,
    workspaceId: ctx.workspaceId,
  })
  if (existing) {
    return yield* Effect.fail(new ConflictError('This link already exists'))
  }

  const id = yield* commandUuid
  const now = currentEpochSeconds()

  yield* commands.run(insertIssueLinkQuery, {
    createdAt: now,
    createdById: ctx.userId,
    id,
    sourceIssueId: canon.source,
    targetIssueId: canon.target,
    type: canon.type,
    workspaceId: ctx.workspaceId,
  })

  yield* Effect.promise(async () => cache.invalidate(ctx.kv, `issue:${ctx.workspaceId}:${canon.source}`))
  yield* Effect.promise(async () => cache.invalidate(ctx.kv, `issue:${ctx.workspaceId}:${canon.target}`))

  return { id }
}, Effect.uninterruptible)

export const deleteLink = Effect.fn('deleteLink')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  if (ctx.role === 'viewer') {
    return yield* Effect.fail(new ForbiddenError('Insufficient permissions'))
  }
  const { id } = yield* decodeStrictEffectWith(decodeDeleteIssueLink, raw)

  const commands = d1Commands(ctx.db)
  const existing = yield* commands.run(findIssueLinkByIdQuery, { id, workspaceId: ctx.workspaceId })
  if (!existing) {
    return yield* Effect.fail(new NotFoundError('Link not found'))
  }

  if (!isWorkspaceAdmin(ctx.role)) {
    const endpoints = yield* commands.run(listIssueProjectsByIdsQuery, {
      issueIdsJson: JSON.stringify([existing.sourceIssueId, existing.targetIssueId]),
      workspaceId: ctx.workspaceId,
    })
    yield* Effect.forEach(endpoints, ({ projectId }) => requireIssueProjectWrite(ctx, projectId, 'Link not found'), {
      discard: true,
    })
  }

  yield* commands.run(deleteIssueLinkQuery, { id, workspaceId: ctx.workspaceId })

  yield* Effect.promise(async () => cache.invalidate(ctx.kv, `issue:${ctx.workspaceId}:${existing.sourceIssueId}`))
  yield* Effect.promise(async () => cache.invalidate(ctx.kv, `issue:${ctx.workspaceId}:${existing.targetIssueId}`))

  return { ok: true }
}, Effect.uninterruptible)

export const listLinksForIssue = Effect.fn('listLinksForIssue')(function* (ctx: ServiceCtx, raw: unknown) {
  const { issueId: rawIssueId } = yield* decodeStrictEffectWith(decodeListIssueLinks, raw)
  const issueId = yield* resolveIssueReference(ctx, rawIssueId, 'Issue not found')

  if (!isWorkspaceAdmin(ctx.role)) {
    const issue = yield* d1Commands(ctx.db).run(findIssueProjectQuery, { issueId, workspaceId: ctx.workspaceId })
    if (!issue || Predicate.isNullish(yield* effectiveProjectRole(ctx, issue.projectId))) {
      return yield* Effect.fail(new NotFoundError('Issue not found'))
    }
  }

  return yield* queryLinks(ctx, issueId, visibleProjectPredicate(ctx, 'projects.id'))
})
