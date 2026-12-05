import { Array, Iterable, Option, Predicate, Result, Schema } from 'effect'
import type { Effect } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { ReviewTargetSchema } from '#contracts/review-targets.ts'
import type { ReviewStatus, ReviewTarget } from '#contracts/review-targets.ts'

import { queryEffect } from './errors.ts'
import type { DataQueryError } from './errors.ts'

/** Trusted app-authored predicates, never request input. Aliases: a attachment, w linked page. */
export interface AttachmentVisibility {
  sql: string
  params: Readonly<unknown[]>
}
export interface AttachmentQueryOptions {
  ownerVisibility?: AttachmentVisibility
  linkedWikiVisibility?: AttachmentVisibility
}
export interface AttachmentListOptions extends AttachmentQueryOptions {
  entityType: 'issue' | 'wiki_page'
  entityId: string
}
export interface AttachmentMetadata {
  id: string
  kind: 'file' | 'wiki_ref' | 'url'
  filename: string
  contentType: string
  size: number
  url?: string
  createdAt: number
  reviewStatus?: ReviewStatus
  wikiPage?: {
    id: string
    title: string
    slug: string
  }
}
interface AttachmentRow {
  id: string
  kind: AttachmentMetadata['kind']
  filename: string
  content_type: string
  size: number
  url: string | null
  created_at: number
  review_status: ReviewStatus | null
  wiki_page_id: string | null
  wiki_page_slug: string | null
  wiki_page_title: string | null
}
type ReviewTargetRow = Omit<ReviewTarget, 'url'> & { entity_id: string; url: string | null }
const decodeReviewTarget = Schema.decodeUnknownResult(ReviewTargetSchema)

const toMetadata = function toMetadata(row: AttachmentRow): AttachmentMetadata {
  const { url, review_status: reviewStatus, wiki_page_id: id, wiki_page_title: title, wiki_page_slug: slug } = row
  const metadata: AttachmentMetadata = {
    id: row.id,
    kind: row.kind,
    filename: row.filename,
    contentType: row.content_type,
    size: row.size,
    createdAt: row.created_at,
  }
  if (Predicate.isNotNullish(url)) {
    metadata.url = url
  }
  if (Predicate.isNotNullish(reviewStatus)) {
    metadata.reviewStatus = reviewStatus
  }
  if (row.kind === 'wiki_ref' && isNonEmptyText(id) && Predicate.isNotNullish(title) && Predicate.isNotNullish(slug)) {
    metadata.wikiPage = { id, title, slug }
  }
  return metadata
}
const metadataQuery = function metadataQuery(
  db: D1Database,
  scope: AttachmentQueryOptions & { workspaceId: string },
  filter: AttachmentVisibility,
): D1PreparedStatement {
  const linked = scope.linkedWikiVisibility
  const owner = scope.ownerVisibility
  return db
    .prepare(`SELECT a.id, a.kind, a.filename, a.content_type, a.size, a.url, a.created_at, a.review_status,
		w.id AS wiki_page_id, w.slug AS wiki_page_slug, w.title AS wiki_page_title
		FROM attachments a LEFT JOIN wiki_pages w
		ON w.id = a.linked_wiki_page_id AND w.workspace_id = a.workspace_id AND w.deleted_at IS NULL
		${linked ? `AND (w.project_id IS NULL OR ${linked.sql})` : ''}
		WHERE a.workspace_id = ? AND ${filter.sql} ${owner ? `AND (${owner.sql})` : ''}
		ORDER BY a.created_at ASC`)
    .bind(...(linked?.params ?? []), scope.workspaceId, ...filter.params, ...(owner?.params ?? []))
}
/**
 * The caller supplies policy predicates. The query always retains tenant and entity scope.
 *
 * @param {D1Database} db The D1 connection used for this query.
 * @param {string} workspaceId The workspace identifier used in the request.
 * @param {AttachmentListOptions} options The owner entity and caller-supplied visibility predicates.
 * @returns {Effect.Effect<AttachmentMetadata[], DataQueryError>} An effect that reads matching metadata in creation order.
 */
export const listAttachments = function listAttachments(
  db: D1Database,
  workspaceId: string,
  options: AttachmentListOptions,
): Effect.Effect<AttachmentMetadata[], DataQueryError> {
  return queryEffect('listAttachments', async () => {
    const rows = await metadataQuery(
      db,
      { ...options, workspaceId },
      { sql: 'a.entity_type = ? AND a.entity_id = ?', params: [options.entityType, options.entityId] },
    ).all<AttachmentRow>()
    return rows.results.map((row) => toMetadata(row))
  })
}
export const findAttachment = function findAttachment(
  db: D1Database,
  workspaceId: string,
  options: AttachmentQueryOptions & { id: string },
): Effect.Effect<Option.Option<AttachmentMetadata>, DataQueryError> {
  return queryEffect('findAttachment', async () => {
    const row = await metadataQuery(
      db,
      { ...options, workspaceId },
      { sql: 'a.id = ?', params: [options.id] },
    ).first<AttachmentRow>()
    return Option.map(Option.fromNullishOr(row), toMetadata)
  })
}

/**
 * Callers authorize the issue set first. Every query independently retains workspace and owner scope.
 *
 * @param {D1Database} db The D1 connection used for this query.
 * @param {string} workspaceId The workspace identifier used in the request.
 * @param {Readonly<string[]>} issueIds The issue IDs authorized by the caller.
 * @returns {Effect.Effect<Map<string, ReviewTarget[]>, DataQueryError>} An effect that groups the selected review targets by issue ID.
 */
export const listIssueReviewTargets = function listIssueReviewTargets(
  db: D1Database,
  workspaceId: string,
  issueIds: Readonly<string[]>,
): Effect.Effect<Map<string, ReviewTarget[]>, DataQueryError> {
  return queryEffect('listIssueReviewTargets', async () => {
    const targets = new Map<string, ReviewTarget[]>()
    if (Array.isReadonlyArrayEmpty(issueIds)) {
      return targets
    }
    const rows = await db
      .prepare(`SELECT a.entity_id, a.id, a.kind, a.filename, a.url, a.review_status AS status
      FROM attachments a INNER JOIN issues i ON i.id = a.entity_id AND i.workspace_id = a.workspace_id
      WHERE a.workspace_id = ? AND a.entity_type = 'issue' AND a.kind IN ('file', 'url')
        AND a.review_status IS NOT NULL AND a.entity_id IN (SELECT value FROM json_each(?))
      ORDER BY CASE WHEN a.review_status = 'in_review' THEN 0 ELSE 1 END, a.created_at ASC, a.id ASC`)
      .bind(workspaceId, JSON.stringify(issueIds))
      .all<ReviewTargetRow>()
    Iterable.forEach(rows.results, ({ entity_id, url, ...row }) => {
      const target = Result.getOrThrow(decodeReviewTarget(Predicate.isNotNullish(url) ? { ...row, url } : row))
      const issueTargets = targets.get(entity_id) ?? []
      issueTargets.push(target)
      targets.set(entity_id, issueTargets)
    })
    return targets
  })
}
