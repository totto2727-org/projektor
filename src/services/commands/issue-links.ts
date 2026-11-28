import { and, eq, inArray } from 'drizzle-orm'
import { Predicate, Effect } from 'effect'
import { z } from 'zod'

import { CreateIssueLinkSchema, DeleteIssueLinkSchema, ListIssueLinksSchema } from '#contracts/inputs/issues.ts'
import type { LinkTypeStoredEnum } from '#contracts/inputs/issues.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { drizzle, schema } from '#db'
import { listLinksForIssue as queryLinks } from '#services/issue-links.ts'
import type { IssueLinkRow } from '#services/issue-links.ts'

import { canWriteProject, effectiveProjectRole, isWorkspaceAdmin, visibleProjectPredicate } from './access.ts'
import * as cache from './cache.ts'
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

type StoredLinkType = z.infer<typeof LinkTypeStoredEnum>
// Normalise the (source, target, type) triple to its canonical stored form.
// 'blocked_by' (A blocked_by B) becomes 'blocks' (B blocks A).
// 'relates_to' and 'duplicates' are symmetric: canonicalise by lexicographic order.
const canonicalize = function canonicalize(
  source: string,
  target: string,
  type: z.infer<typeof CreateIssueLinkSchema>['type'],
): { source: string; target: string; type: StoredLinkType } {
  if (source === target) {
    throw new ValidationError(validationIssues(['An issue cannot link to itself'], {}))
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

export const createLink = async function createLink(
  ctx: ServiceCtx,
  raw: unknown,
): Promise<{ id: ReturnType<typeof crypto.randomUUID> }> {
  if (ctx.role === 'viewer') {
    throw new ForbiddenError('Insufficient permissions')
  }
  const result = CreateIssueLinkSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(z.flattenError(result.error))
  }
  // oxlint-disable-next-line rules/no-effect-runtime-run -- Link creation resolves both endpoints before authorizing and persisting the link.
  const [sourceIssueId, targetIssueId] = await Effect.runPromise(
    Effect.gen(function* () {
      const source = yield* resolveIssueReference(ctx, result.data.sourceIssueId, 'Source issue not found')
      const target = yield* resolveIssueReference(ctx, result.data.targetIssueId, 'Target issue not found')
      return [source, target] as const
    }),
  )

  const canon = canonicalize(sourceIssueId, targetIssueId, result.data.type)
  const orm = drizzle(ctx.db, { schema })

  await requireWritableLinkEndpoints(ctx, orm, canon)

  // Reject duplicate pairs (same source+target+type in canonical form)
  const existing = await orm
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
    .get()
  if (existing) {
    throw new ConflictError('This link already exists')
  }

  const id = crypto.randomUUID()
  const now = currentEpochSeconds()

  await orm.insert(schema.issueLinks).values(
    fieldsInOrder([
      ['id', id],
      ['workspaceId', ctx.workspaceId],
      ['sourceIssueId', canon.source],
      ['targetIssueId', canon.target],
      ['type', canon.type],
      ['createdById', ctx.userId],
      ['createdAt', now],
    ]),
  )

  await cache.invalidate(ctx.kv, `issue:${ctx.workspaceId}:${canon.source}`)
  await cache.invalidate(ctx.kv, `issue:${ctx.workspaceId}:${canon.target}`)

  return { id }
}

export const deleteLink = async function deleteLink(ctx: ServiceCtx, raw: unknown): Promise<{ ok: boolean }> {
  if (ctx.role === 'viewer') {
    throw new ForbiddenError('Insufficient permissions')
  }
  const result = DeleteIssueLinkSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(z.flattenError(result.error))
  }
  const { id } = result.data

  const orm = drizzle(ctx.db, { schema })
  const existing = await orm
    .select({
      id: schema.issueLinks.id,
      sourceIssueId: schema.issueLinks.sourceIssueId,
      targetIssueId: schema.issueLinks.targetIssueId,
    })
    .from(schema.issueLinks)
    .where(and(eq(schema.issueLinks.id, id), eq(schema.issueLinks.workspaceId, ctx.workspaceId)))
    .get()
  if (!existing) {
    throw new NotFoundError('Link not found')
  }

  if (!isWorkspaceAdmin(ctx.role)) {
    const endpoints = await orm
      .select(endpointColumns)
      .from(schema.issues)
      .where(
        and(
          eq(schema.issues.workspaceId, ctx.workspaceId),
          inArray(schema.issues.id, [existing.sourceIssueId, existing.targetIssueId]),
        ),
      )
    // oxlint-disable-next-line rules/no-for-loops -- Check endpoints in query order before deleting the link.
    for (const ep of endpoints) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Stop on the first denied endpoint without querying later endpoints or deleting the link.
      await requireIssueProjectWrite(ctx, ep.projectId, 'Link not found')
    }
  }

  await orm
    .delete(schema.issueLinks)
    .where(and(eq(schema.issueLinks.id, id), eq(schema.issueLinks.workspaceId, ctx.workspaceId)))

  await cache.invalidate(ctx.kv, `issue:${ctx.workspaceId}:${existing.sourceIssueId}`)
  await cache.invalidate(ctx.kv, `issue:${ctx.workspaceId}:${existing.targetIssueId}`)

  return { ok: true }
}

export const readIssueLinks = Effect.fn('readIssueLinks')(function* (ctx: ServiceCtx, raw: unknown) {
  const result = ListIssueLinksSchema.safeParse(raw)
  if (!result.success) {
    return yield* Effect.fail(new ValidationError(z.flattenError(result.error)))
  }
  const issueId = yield* resolveIssueReference(ctx, result.data.issueId, 'Issue not found')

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
export const listLinksForIssue = async function listLinksForIssue(
  ctx: ServiceCtx,
  raw: unknown,
): Promise<IssueLinkRow[]> {
  // oxlint-disable-next-line rules/no-effect-runtime-run -- The links command returns the result of reference resolution, authorization and the linked-row query as one Promise.
  return Effect.runPromise(readIssueLinks(ctx, raw))
}
