import { and, eq, inArray } from 'drizzle-orm'
import { Effect, Predicate, Schema, identity } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { decodeStrictEffectWith } from '#contracts/inputs/common.ts'
import { CreateIssueLinkSchema, DeleteIssueLinkSchema, ListIssueLinksSchema } from '#contracts/inputs/issues.ts'
import type { LinkTypeStoredEnum } from '#contracts/inputs/issues.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { drizzle, schema } from '#db'
import { listLinksForIssue as queryLinks } from '#services/issue-links.ts'

import { canWriteProject, effectiveProjectRole, isWorkspaceAdmin, visibleProjectPredicate } from './access.ts'
import * as cache from './cache.ts'
import { commandUuid } from './command-uuid.ts'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import { resolveIssueReference } from './issue-lookup.ts'
import type { ServiceCtx } from './types.ts'

/*
 * PROJ-311: linking touches two issues; a non-admin must be able to write to the
 * project each issue belongs to (a missing grant reads as "issue not found").
 */
const requireIssueProjectWrite = async function requireIssueProjectWrite(
  ctx: ServiceCtx,
  projectId: string,
  notFoundLabel: string,
): Promise<void> {
  if (isWorkspaceAdmin(ctx.role)) {
    return
  }
  const role = await effectiveProjectRole(ctx, projectId)
  if (Predicate.isNullish(role)) {
    throw new NotFoundError(notFoundLabel)
  }
  if (!canWriteProject(role)) {
    throw new ForbiddenError('Insufficient permissions')
  }
}

const endpointColumns = { id: schema.issues.id, projectId: schema.issues.projectId }

type StoredLinkType = typeof LinkTypeStoredEnum.Type

const decodeCreateIssueLink = Schema.decodeUnknownResult(CreateIssueLinkSchema, { onExcessProperty: 'error' })
const decodeDeleteIssueLink = Schema.decodeUnknownResult(DeleteIssueLinkSchema, { onExcessProperty: 'error' })
const decodeListIssueLinks = Schema.decodeUnknownResult(ListIssueLinksSchema, { onExcessProperty: 'error' })

// Normalise the (source, target, type) triple to its canonical stored form.
// 'blocked_by' (A blocked_by B) becomes 'blocks' (B blocks A).
// 'relates_to' and 'duplicates' are symmetric: canonicalise by lexicographic order.
const canonicalize = function canonicalize(
  source: string,
  target: string,
  type: (typeof CreateIssueLinkSchema.Type)['type'],
): { source: string; target: string; type: StoredLinkType } {
  if (source === target) {
    throw new ValidationError(validationIssues(['An issue cannot link to itself']))
  }
  if (type === 'blocked_by') {
    return { source: target, target: source, type: 'blocks' }
  }
  if (type === 'relates_to' || type === 'duplicates') {
    const [firstId, secondId] = source < target ? [source, target] : [target, source]
    return { source: firstId, target: secondId, type }
  }
  return { source, target, type }
}

const requireWritableLinkEndpoints = async function requireWritableLinkEndpoints(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle<typeof schema>>,
  canon: ReturnType<typeof canonicalize>,
): Promise<void> {
  // Verify both issues exist and belong to this workspace
  const sourceEndpoint = orm
    .select(endpointColumns)
    .from(schema.issues)
    .where(and(eq(schema.issues.id, canon.source), eq(schema.issues.workspaceId, ctx.workspaceId)))
    .get()
  const targetEndpoint = orm
    .select(endpointColumns)
    .from(schema.issues)
    .where(and(eq(schema.issues.id, canon.target), eq(schema.issues.workspaceId, ctx.workspaceId)))
    .get()
  const [src, tgt] = await Promise.all([sourceEndpoint, targetEndpoint])
  if (!src) {
    throw new NotFoundError('Source issue not found')
  }
  if (!tgt) {
    throw new NotFoundError('Target issue not found')
  }
  await requireIssueProjectWrite(ctx, src.projectId, 'Source issue not found')
  await requireIssueProjectWrite(ctx, tgt.projectId, 'Target issue not found')
}

export const createLink = Effect.fn('createLink')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<{ id: string }, unknown, SecureRandom.SecureRandom> {
  if (ctx.role === 'viewer') {
    throw new ForbiddenError('Insufficient permissions')
  }
  const data = yield* decodeStrictEffectWith(decodeCreateIssueLink, raw)
  const sourceIssueId = yield* resolveIssueReference(ctx, data.sourceIssueId, 'Source issue not found')
  const targetIssueId = yield* resolveIssueReference(ctx, data.targetIssueId, 'Target issue not found')

  const canon = canonicalize(sourceIssueId, targetIssueId, data.type)
  const orm = drizzle(ctx.db, { schema })

  yield* Effect.promise(async () => requireWritableLinkEndpoints(ctx, orm, canon))

  // Reject duplicate pairs (same source+target+type in canonical form)
  const existing = yield* Effect.promise(async () =>
    orm
      .select({ id: schema.issueLinks.id })
      .from(schema.issueLinks)
      .where(
        and(
          eq(schema.issueLinks.workspaceId, ctx.workspaceId),
          eq(schema.issueLinks.sourceIssueId, canon.source),
          eq(schema.issueLinks.targetIssueId, canon.target),
          eq(schema.issueLinks.type, canon.type),
        ),
      )
      .get(),
  )
  if (existing) {
    throw new ConflictError('This link already exists')
  }

  const id = yield* commandUuid
  const now = currentEpochSeconds()

  yield* Effect.promise(async () =>
    orm.insert(schema.issueLinks).values(
      fieldsInOrder([
        ['id', id],
        ['workspaceId', ctx.workspaceId],
        ['sourceIssueId', canon.source],
        ['targetIssueId', canon.target],
        ['type', canon.type],
        ['createdById', ctx.userId],
        ['createdAt', now],
      ]),
    ),
  )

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

  const orm = drizzle(ctx.db, { schema })
  const existing = yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm
        .select({
          id: schema.issueLinks.id,
          sourceIssueId: schema.issueLinks.sourceIssueId,
          targetIssueId: schema.issueLinks.targetIssueId,
        })
        .from(schema.issueLinks)
        .where(and(eq(schema.issueLinks.id, id), eq(schema.issueLinks.workspaceId, ctx.workspaceId)))
        .get(),
  })
  if (!existing) {
    return yield* Effect.fail(new NotFoundError('Link not found'))
  }

  if (!isWorkspaceAdmin(ctx.role)) {
    const endpoints = yield* Effect.tryPromise({
      catch: identity,
      try: async () =>
        orm
          .select(endpointColumns)
          .from(schema.issues)
          .where(
            and(
              eq(schema.issues.workspaceId, ctx.workspaceId),
              inArray(schema.issues.id, [existing.sourceIssueId, existing.targetIssueId]),
            ),
          ),
    })
    yield* Effect.tryPromise({
      catch: identity,
      try: async () =>
        globalThis.Array.fromAsync(endpoints, async ({ projectId }) =>
          requireIssueProjectWrite(ctx, projectId, 'Link not found'),
        ),
    })
  }

  yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm
        .delete(schema.issueLinks)
        .where(and(eq(schema.issueLinks.id, id), eq(schema.issueLinks.workspaceId, ctx.workspaceId))),
  })

  yield* Effect.tryPromise({
    catch: identity,
    try: async () => cache.invalidate(ctx.kv, `issue:${ctx.workspaceId}:${existing.sourceIssueId}`),
  })
  yield* Effect.tryPromise({
    catch: identity,
    try: async () => cache.invalidate(ctx.kv, `issue:${ctx.workspaceId}:${existing.targetIssueId}`),
  })

  return { ok: true }
}, Effect.uninterruptible)

export const listLinksForIssue = Effect.fn('listLinksForIssue')(function* (ctx: ServiceCtx, raw: unknown) {
  const { issueId: rawIssueId } = yield* decodeStrictEffectWith(decodeListIssueLinks, raw)
  const issueId = yield* resolveIssueReference(ctx, rawIssueId, 'Issue not found')

  const orm = drizzle(ctx.db, { schema })

  // PROJ-311: don't leak links for an issue in a project the user can't see.
  if (!isWorkspaceAdmin(ctx.role)) {
    const issue = yield* Effect.promise(async () =>
      orm
        .select({ projectId: schema.issues.projectId })
        .from(schema.issues)
        .where(and(eq(schema.issues.id, issueId), eq(schema.issues.workspaceId, ctx.workspaceId)))
        .get(),
    )
    if (!issue || Predicate.isNullish(yield* Effect.promise(async () => effectiveProjectRole(ctx, issue.projectId)))) {
      return yield* Effect.fail(new NotFoundError('Issue not found'))
    }
  }

  return yield* queryLinks(ctx, issueId, visibleProjectPredicate(ctx, schema.projects.id))
})
