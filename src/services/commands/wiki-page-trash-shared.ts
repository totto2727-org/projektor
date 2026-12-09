import { Array, Effect, Predicate } from 'effect'

import { SECONDS_PER_DAY } from '#contracts/time.ts'

import { effectiveProjectRole, isWorkspaceAdmin } from './access.ts'
import { ForbiddenError } from './errors.ts'
import listLiveWikiChildrenByParentsQuery from './sql/list-live-wiki-children-by-parents.sql'
import listTrashedWikiChildrenByParentsQuery from './sql/list-trashed-wiki-children-by-parents.sql'
import type { ServiceCtx } from './types.ts'

const WIKI_TRASH_RETENTION_DAYS = 30
export const WIKI_TRASH_RETENTION_SECONDS = WIKI_TRASH_RETENTION_DAYS * SECONDS_PER_DAY

type WikiDescendantScope =
  | Readonly<{ kind: 'live'; workspaceId: string }>
  | Readonly<{ kind: 'trashBatch'; trashBatchId: string | null; workspaceId: string }>

const walkWikiDescendants = async function walkWikiDescendants(
  rootId: string,
  fetchChildren: (parentIdsJson: string) => Promise<{ id: string }[]>,
): Promise<string[]> {
  const descendants: string[] = []
  const visit = async (frontier: string[]): Promise<void> => {
    if (Array.isArrayEmpty(frontier)) {
      return
    }
    const children = await fetchChildren(JSON.stringify(frontier))
    const next = children.map((child) => child.id)
    descendants.push(...next)
    await visit(next)
  }
  await visit([rootId])
  return descendants
}

export const collectDescendantIds = async function collectDescendantIds(
  db: D1Database,
  rootId: string,
  scope: WikiDescendantScope,
): Promise<string[]> {
  if (scope.kind === 'live') {
    return walkWikiDescendants(rootId, async (parentIdsJson) =>
      listLiveWikiChildrenByParentsQuery.run(db, { parentIdsJson, workspaceId: scope.workspaceId }),
    )
  }
  const { trashBatchId, workspaceId } = scope
  if (Predicate.isNullish(trashBatchId)) {
    return []
  }
  return walkWikiDescendants(rootId, async (parentIdsJson) =>
    listTrashedWikiChildrenByParentsQuery.run(db, { parentIdsJson, trashBatchId, workspaceId }),
  )
}

export const requireWikiDelete = Effect.fn('requireWikiDelete')(function* (
  ctx: ServiceCtx,
  projectId: string | null,
): Effect.fn.Return<void, ForbiddenError> {
  if (Predicate.isNullish(projectId)) {
    if (ctx.role !== 'admin' && ctx.role !== 'owner') {
      yield* Effect.fail(new ForbiddenError('Insufficient permissions'))
    }
    return
  }
  if (!isWorkspaceAdmin(ctx.role) && (yield* effectiveProjectRole(ctx, projectId)) !== 'admin') {
    yield* Effect.fail(new ForbiddenError('Insufficient permissions'))
  }
})
