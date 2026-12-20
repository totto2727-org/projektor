import { Array, Effect, Schema } from 'effect'

import { IssueLinkTypeSchema } from '#db/decoders.ts'
import type { IssueLinkType } from '#db/decoders.ts'
import { d1Queries, runDynamicD1All } from '#db/reylo.ts'
import type { SqlPredicate } from '#db/reylo.ts'

import type { ServiceCtx } from './commands/types.ts'
import { DataQueryError } from './errors.ts'
import listIssueLinksRawSql from './sql/list-issue-links-raw.sql'

const MISSING_LINKED_ISSUE_NUMBER = 0
const isIssueLinkType = Schema.is(IssueLinkTypeSchema)

export interface IssueLinkRow {
  id: string
  type: 'blocks' | 'blocked_by' | 'relates_to' | 'duplicates'
  linkedIssueId: string
  linkedIssueTitle: string
  linkedIssueNumber: number
  linkedIssueProjectKey: string
  linkedIssueStatusCategory: string
  createdById: string
  createdAt: number
}

interface LinkedIssueProjection {
  id: string
  title: string
  number: number
  statusCategory: string | null
  projectKey: string | null
}

const relativeLink = function relativeLink(
  row: Readonly<{
    createdAt: number
    createdById: string
    id: string
    sourceIssueId: string
    targetIssueId: string
    type: IssueLinkType
  }>,
  issueId: string,
): Pick<IssueLinkRow, 'id' | 'type' | 'linkedIssueId' | 'createdById' | 'createdAt'> {
  return {
    createdAt: row.createdAt,
    createdById: row.createdById,
    id: row.id,
    linkedIssueId: row.sourceIssueId === issueId ? row.targetIssueId : row.sourceIssueId,
    type: row.sourceIssueId !== issueId && row.type === 'blocks' ? 'blocked_by' : row.type,
  }
}

export const listLinksForIssue = function listLinksForIssue(
  scope: Pick<ServiceCtx, 'db' | 'workspaceId'>,
  issueId: string,
  visibility?: SqlPredicate,
): Effect.Effect<IssueLinkRow[], DataQueryError> {
  return Effect.gen(function* () {
    const rawRows = yield* d1Queries(scope.db).run('listLinksForIssue', listIssueLinksRawSql, {
      issueId,
      workspaceId: scope.workspaceId,
    })
    const enriched = yield* Effect.forEach(rawRows, (row) =>
      isIssueLinkType(row.type)
        ? Effect.succeed(relativeLink({ ...row, id: row.id ?? '', type: row.type }, issueId))
        : Effect.fail(
            new DataQueryError({
              cause: { expected: 'IssueLinkType', value: row.type },
              operation: 'listLinksForIssue',
            }),
          ),
    )
    if (Array.isArrayEmpty(enriched)) {
      return []
    }
    const linkedIds = [...new Set(enriched.map((link) => link.linkedIssueId))]
    const clauses = ['issues.id IN (SELECT value FROM json_each(?))', 'issues.workspace_id = ?']
    const params: unknown[] = [JSON.stringify(linkedIds), scope.workspaceId]
    if (visibility) {
      clauses.push(`(${visibility.sql})`)
      params.push(...visibility.params)
    }
    const issueRows = yield* runDynamicD1All<LinkedIssueProjection>(scope.db, 'listLinksForIssue', {
      params,
      sql: `SELECT
        issues.id,
        issues.title,
        issues.number,
        issues.status_category AS statusCategory,
        projects.key AS projectKey
      FROM issues
      LEFT JOIN projects ON issues.project_id = projects.id
      WHERE ${clauses.join(' AND ')}`,
    })
    const byId = new Map(issueRows.map((row) => [row.id, row]))
    return enriched
      .filter((link) => !visibility || byId.has(link.linkedIssueId))
      .map((link) => {
        const linked = byId.get(link.linkedIssueId)
        return {
          createdAt: link.createdAt,
          createdById: link.createdById,
          id: link.id,
          linkedIssueId: link.linkedIssueId,
          linkedIssueNumber: linked?.number ?? MISSING_LINKED_ISSUE_NUMBER,
          linkedIssueProjectKey: linked?.projectKey ?? '',
          linkedIssueStatusCategory: linked?.statusCategory ?? '',
          linkedIssueTitle: linked?.title ?? '',
          type: link.type,
        }
      })
  })
}
