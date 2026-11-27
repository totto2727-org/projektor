import { sql } from 'drizzle-orm'
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core'
import { String, Predicate, Effect, Schema } from 'effect'

import { ScopeError } from '#contracts/errors.ts'
import type { ApiError } from '#contracts/errors.ts'
import { HTTP_BAD_REQUEST, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import type { ReviewFilter, ReviewTarget } from '#contracts/review-targets.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { WikiSearchResultsSchema } from '#contracts/web-schemas/issue-actions.ts'
import {
  normalizeAttachments,
  normalizeComments,
  normalizeIssue,
  normalizeIssuePage,
  normalizeLinks,
} from '#contracts/web-schemas/issues.ts'
import type { Attachment, Comment, Issue, IssueLink, IssuePage } from '#contracts/web-schemas/issues.ts'
import { schema } from '#db'
import { listComments } from '#services/comments.ts'
import { listAttachments, listIssueReviewTargets } from '#services/files.ts'
import type { AttachmentMetadata } from '#services/files.ts'
import { listLinksForIssue } from '#services/issue-links.ts'
import * as issueQueries from '#services/issues.ts'
import { searchWiki } from '#services/wiki.ts'

import {
  authorizeDataEntity,
  checkedPageRead,
  dataError,
  requireDataProject,
  requireDataWorkspace,
  visibleProjectPredicate,
} from './data-context.ts'
import { decodeListOptions, decodeOptionalReviewFilter } from './issue-list-query.ts'
import { CoreReadServices as RequestServices } from './read-services.ts'
import type { RequestScope } from './scope.ts'

type IssueRead<A> = Effect.Effect<A, ScopeError | ApiError, RequestServices>

const decodeWikiSearchResults = Schema.decodeEffect(WikiSearchResultsSchema)

const withReviewTargets = <Row extends { id: string }>(
  issue: Row,
  targets: ReadonlyMap<string, ReviewTarget[]>,
): Row & { reviewTargets: ReviewTarget[] } => ({ ...issue, reviewTargets: targets.get(issue.id) ?? [] })

export const readDataIssue = function readDataIssue(
  scope: RequestScope,
  workspaceId: string,
  identifier: string,
  projectId?: string,
): IssueRead<Issue> {
  return Effect.gen(function* () {
    const { db } = yield* RequestServices
    yield* checkedPageRead(() => requireDataWorkspace(scope, workspaceId))
    const row = yield* issueQueries
      .getIssue(
        db,
        workspaceId,
        issueQueries.ISSUE_REF_PATTERN.test(identifier) ? { ref: identifier } : { id: identifier },
      )
      .pipe(Effect.mapError(dataError))
    if (!row) {
      return yield* new ScopeError(HTTP_NOT_FOUND, 'Issue not found.')
    }
    yield* checkedPageRead(() => authorizeDataEntity(scope, workspaceId, { projectId: row.project_id }))
    if (Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId) && row.project_id !== projectId) {
      return yield* new ScopeError(HTTP_NOT_FOUND, 'Issue not found in the selected project.')
    }
    const extras = yield* issueQueries.getIssueExtras(db, workspaceId, row.id).pipe(Effect.mapError(dataError))
    const targets = yield* listIssueReviewTargets(db, workspaceId, [row.id]).pipe(Effect.mapError(dataError))
    return normalizeIssue(withReviewTargets({ ...row, ...extras }, targets))
  })
}
export const readDataIssuePage = function readDataIssuePage(
  scope: RequestScope,
  workspaceId: string,
  params: URLSearchParams,
): IssueRead<IssuePage> {
  return Effect.gen(function* () {
    const { db } = yield* RequestServices
    yield* checkedPageRead(() => requireDataWorkspace(scope, workspaceId))
    const decoded = yield* decodeListOptions(params, scope)
    const options: issueQueries.IssueListOptions = decoded.options
    const projectValue = params.get('project')
    if (Predicate.isNotNullish(projectValue) && String.isNonEmpty(projectValue)) {
      const project = scope.projects.find(
        (entry) => entry.workspace_id === workspaceId && (entry.id === projectValue || entry.key === projectValue),
      )
      options.projectId = (yield* checkedPageRead(() =>
        requireDataProject(scope, project?.id ?? projectValue, workspaceId),
      )).id
    }
    if (Predicate.isNotNullish(options.parentId) && issueQueries.ISSUE_REF_PATTERN.test(options.parentId)) {
      options.parentId = (yield* readDataIssue(scope, workspaceId, options.parentId)).id
    }
    const { cfKey, cfOp, cfValue } = decoded
    if (Predicate.isNotNullish(cfKey) && String.isNonEmpty(cfKey)) {
      const field = yield* issueQueries.findIssueCustomField(db, workspaceId, cfKey).pipe(Effect.mapError(dataError))
      if (!field) {
        return yield* new ScopeError(HTTP_BAD_REQUEST, 'Unknown custom field key.')
      }
      options.customField = { id: field.id, op: cfOp ?? 'eq', value: cfValue ?? '' }
    }
    const visibility = yield* checkedPageRead(() =>
      visibleProjectPredicate(scope, workspaceId, schema.issues.projectId),
    )
    const page = yield* issueQueries.listIssues(db, workspaceId, options, visibility).pipe(Effect.mapError(dataError))
    const targets = yield* listIssueReviewTargets(
      db,
      workspaceId,
      page.items.map((entry) => entry.id),
    ).pipe(Effect.mapError(dataError))
    return normalizeIssuePage({
      ...page,
      items: page.items.map((entry) => withReviewTargets(entry, targets)),
    })
  })
}
export const searchDataIssues = function searchDataIssues(
  scope: RequestScope,
  workspaceId: string,
  query: string,
  projectId?: string,
  review?: ReviewFilter,
): IssueRead<(issueQueries.IssueSearchRow & { reviewTargets: ReviewTarget[] })[]> {
  return Effect.gen(function* () {
    const { db } = yield* RequestServices
    yield* checkedPageRead(() => requireDataWorkspace(scope, workspaceId))
    const reviewFilter = yield* decodeOptionalReviewFilter(review).pipe(
      Effect.mapError(() => new ScopeError(HTTP_BAD_REQUEST, 'Invalid review filter.')),
    )
    if (Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId)) {
      yield* checkedPageRead(() => requireDataProject(scope, projectId, workspaceId))
    }
    if (!query.length) {
      return yield* new ScopeError(HTTP_BAD_REQUEST, 'A search query is required.')
    }
    const predicate = yield* checkedPageRead(() => visibleProjectPredicate(scope, workspaceId, sql`i.project_id`))
    const visibility = predicate ? new SQLiteSyncDialect().sqlToQuery(predicate) : undefined
    const rows = yield* issueQueries
      .searchIssues(db, workspaceId, { query, projectId, review: reviewFilter, limit: 20 }, visibility)
      .pipe(Effect.mapError(dataError))
    const targets = yield* listIssueReviewTargets(
      db,
      workspaceId,
      rows.map((entry) => entry.id),
    ).pipe(Effect.mapError(dataError))
    return rows.map((entry) => withReviewTargets(entry, targets))
  })
}
export const readDataComments = function readDataComments(
  scope: RequestScope,
  workspaceId: string,
  identifier: string,
  projectId?: string,
): IssueRead<Comment[]> {
  return Effect.gen(function* () {
    const { db } = yield* RequestServices
    const issue = yield* readDataIssue(scope, workspaceId, identifier, projectId)
    return normalizeComments(yield* listComments(db, workspaceId, issue.id).pipe(Effect.mapError(dataError)))
  })
}
export const readDataLinks = function readDataLinks(
  scope: RequestScope,
  workspaceId: string,
  identifier: string,
  projectId?: string,
): IssueRead<IssueLink[]> {
  return Effect.gen(function* () {
    const { db } = yield* RequestServices
    const issue = yield* readDataIssue(scope, workspaceId, identifier, projectId)
    return normalizeLinks(yield* listLinksForIssue(db, workspaceId, issue.id).pipe(Effect.mapError(dataError)))
  })
}
export const readDataAttachments = function readDataAttachments(
  scope: RequestScope,
  workspaceId: string,
  identifier: string,
  projectId?: string,
): IssueRead<Attachment[]> {
  return Effect.gen(function* () {
    const { db } = yield* RequestServices
    const issue = yield* readDataIssue(scope, workspaceId, identifier, projectId)
    const predicate = yield* checkedPageRead(() => visibleProjectPredicate(scope, workspaceId, sql`w.project_id`))
    const linkedWikiVisibility = predicate ? new SQLiteSyncDialect().sqlToQuery(predicate) : undefined
    const rows = yield* listAttachments(db, workspaceId, {
      entityType: 'issue',
      entityId: issue.id,
      linkedWikiVisibility,
    }).pipe(Effect.mapError(dataError))
    return normalizeAttachments(
      rows.map(({ wikiPage, ...attachment }: AttachmentMetadata) => {
        if (!wikiPage) {
          return attachment
        }
        return Object.assign(attachment, {
          wikiPage: {
            id: wikiPage.id,
            title: wikiPage.title ?? '',
            url: `/wiki/${encodeURIComponent(wikiPage.slug ?? '')}`,
          },
        })
      }),
    )
  })
}

export const searchDataWikiAttachments = function searchDataWikiAttachments(
  scope: RequestScope,
  workspaceId: string,
  query: string,
): IssueRead<typeof WikiSearchResultsSchema.Type> {
  return Effect.gen(function* () {
    const { db } = yield* RequestServices
    yield* checkedPageRead(() => requireDataWorkspace(scope, workspaceId))
    const ftsQuery = query
      .trim()
      .split(/\s+/u)
      .filter((word) => /\w/u.test(word))
      .map((word) => `"${word.replaceAll('"', '""')}"`)
      .join(' ')
    if (!ftsQuery) {
      return []
    }
    const predicate = yield* checkedPageRead(() => visibleProjectPredicate(scope, workspaceId, sql`p.project_id`))
    const visibilitySql = predicate
      ? new SQLiteSyncDialect().sqlToQuery(sql`p.project_id IS NULL OR ${predicate}`)
      : undefined
    const rows = yield* searchWiki(db, workspaceId, ftsQuery, {
      limit: 10,
      offset: 0,
      now: currentEpochSeconds(),
      visibilitySql,
    }).pipe(Effect.mapError(dataError))
    // Wiki searches expose broad metadata, while this picker deliberately consumes identity only.
    return yield* decodeWikiSearchResults(rows).pipe(Effect.mapError(dataError))
  })
}
