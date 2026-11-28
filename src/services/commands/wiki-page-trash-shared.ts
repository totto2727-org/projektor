import { and, eq, inArray, isNull } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { Array, Predicate } from 'effect'

import { SECONDS_PER_DAY } from '#contracts/time.ts'
import { drizzle, schema } from '#db'

import { effectiveProjectRole, isWorkspaceAdmin } from './access.ts'
import { ForbiddenError } from './errors.ts'
import { selectInChunks } from './sql.ts'
import type { ServiceCtx } from './types.ts'

/*
 * PROJ-496 (R14): 30-day trash retention — purgeExpiredWikiPages permanently removes a
 * page (and its R2 attachments) once it's been soft-deleted for at least this long.
 * PROJ-865: exported so worker.ts's cron can find which workspaces have expired trash
 * with the same cutoff, without duplicating the constant.
 */
const WIKI_TRASH_RETENTION_DAYS = 30
export const WIKI_TRASH_RETENTION_SECONDS = WIKI_TRASH_RETENTION_DAYS * SECONDS_PER_DAY

type WikiDescendantScope =
  | Readonly<{ kind: 'live'; workspaceId: string }>
  | Readonly<{ kind: 'trashBatch'; trashBatchId: string | null; workspaceId: string }>

const wikiDescendantCondition = function wikiDescendantCondition(scope: WikiDescendantScope): SQL | undefined {
  if (scope.kind === 'live') {
    return isNull(schema.wikiPages.deletedAt)
  }
  const { trashBatchId } = scope
  return Predicate.isNullish(trashBatchId) ? undefined : eq(schema.wikiPages.trashBatchId, trashBatchId)
}

// PROJ-238: read children breadth-first in chunks under D1's bind limit.
const walkWikiDescendants = async function walkWikiDescendants(
  db: D1Database,
  rootId: string,
  { condition, workspaceId }: Readonly<{ condition: SQL; workspaceId: string }>,
): Promise<string[]> {
  const orm = drizzle(db, { schema })
  const descendants: string[] = []
  // oxlint-disable-next-line rules/no-let -- Each chunked breadth-first read determines the next frontier.
  let frontier = [rootId]
  while (Array.isArrayNonEmpty(frontier)) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Read the children of the previous frontier and stop before issuing further queries or writes if a read fails.
    const children = await selectInChunks(orm, frontier, (chunk) =>
      orm
        .select({ id: schema.wikiPages.id })
        .from(schema.wikiPages)
        .where(
          and(inArray(schema.wikiPages.parentId, chunk), eq(schema.wikiPages.workspaceId, workspaceId), condition),
        ),
    )
    frontier = children.map((child) => child.id)
    descendants.push(...frontier)
  }
  return descendants
}

/*
 * PROJ-496: deletion visits live children and preserves each prior trash retention clock.
 * Restoration visits children in the root's exact trash batch. Independent deletions
 * can share a timestamp, so restoration uses the batch identifier.
 */
export const collectDescendantIds = async function collectDescendantIds(
  db: D1Database,
  rootId: string,
  scope: WikiDescendantScope,
): Promise<string[]> {
  const condition = wikiDescendantCondition(scope)
  return Predicate.isNullish(condition)
    ? []
    : walkWikiDescendants(db, rootId, { condition, workspaceId: scope.workspaceId })
}

/*
 * PROJ-311: workspace-level pages need a workspace admin/owner; a project-scoped
 * page can also be deleted by someone with a project-admin grant.
 */
export const requireWikiDelete = async function requireWikiDelete(
  ctx: ServiceCtx,
  projectId: string | null,
): Promise<void> {
  if (Predicate.isNullish(projectId)) {
    if (ctx.role !== 'admin' && ctx.role !== 'owner') {
      throw new ForbiddenError('Insufficient permissions')
    }
    return
  }
  if (!isWorkspaceAdmin(ctx.role) && (await effectiveProjectRole(ctx, projectId)) !== 'admin') {
    throw new ForbiddenError('Insufficient permissions')
  }
}
