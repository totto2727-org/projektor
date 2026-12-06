import { Predicate } from 'effect'

import type { PageRevision } from '#contracts/inputs/wiki.ts'
import * as wikiData from '#services/wiki.ts'

import { ConflictError } from './errors.ts'
import type { resolvePageByIdOrSlug } from './wiki-page-resolve.ts'
import { getLatestRevisionId, resolveBaseContent } from './wiki-page-write.ts'

const { buildUnifiedDiff } = wikiData

/*
 * PROJ-484: optimistic locking. Omitting baseRevision leaves the write unchecked. When supplied, it
 * must match the page's current latest revision id, or the write is rejected with a
 * structured conflict (current revision id + a unified diff) so the caller can rebase
 * and retry.
 */
export const assertNoUpdateConflict = async function assertNoUpdateConflict(
  db: D1Database,
  page: Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
  precondition?: PageRevision,
): Promise<void> {
  if (Predicate.isNullish(precondition)) {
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
    throw new ConflictError('Wiki page has been modified since the base revision; rebase and retry', {
      currentRevisionId,
      diff,
    })
  }
}
