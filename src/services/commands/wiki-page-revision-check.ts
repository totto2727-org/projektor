import { Predicate } from 'effect'

import type { WikiRevisionPrecondition } from '#contracts/wiki-revision.ts'
import * as wikiData from '#services/wiki.ts'

import { ConflictError } from './errors.ts'
import type { resolvePageByIdOrSlug } from './wiki-page-resolve.ts'
import { getLatestRevisionId, resolveBaseContent } from './wiki-page-write.ts'

const { buildUnifiedDiff } = wikiData

/*
 * PROJ-484: optimistic locking. Omitting baseRevisionId keeps today's last-write-wins
 * behavior during the transition (deprecated — see mcp/wiki.ts docs). When supplied, it
 * must match the page's current latest revision id, or the write is rejected with a
 * structured conflict (current revision id + a unified diff) so the caller can rebase
 * and retry.
 */
export const assertNoUpdateConflict = async function assertNoUpdateConflict(
  db: D1Database,
  page: Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
  precondition: WikiRevisionPrecondition,
): Promise<void> {
  if (precondition.kind === 'unconditional') {
    return
  }
  const currentRevisionId = await getLatestRevisionId(db, page.id)
  const matches =
    precondition.kind === 'no-revision'
      ? Predicate.isNullish(currentRevisionId)
      : currentRevisionId === precondition.revisionId
  if (!matches) {
    const baseContent =
      precondition.kind === 'no-revision'
        ? await resolveBaseContent(db, page)
        : await resolveBaseContent(db, page, precondition.revisionId)
    const diff = buildUnifiedDiff(baseContent, page.content)
    throw new ConflictError('Wiki page has been modified since baseRevisionId; rebase and retry', {
      currentRevisionId,
      diff,
    })
  }
}
