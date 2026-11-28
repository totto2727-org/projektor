import { and, asc, eq, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { Array } from 'effect'
import type { Effect } from 'effect'

import { drizzle, schema } from '#db'

import type { ServiceCtx } from './commands/types.ts'
import { queryEffect } from './errors.ts'
import type { DataQueryError } from './errors.ts'

const MISSING_LINKED_ISSUE_NUMBER = 0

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

const linkedIssueColumns = {
  id: schema.issues.id,
  title: schema.issues.title,
  number: schema.issues.number,
  statusCategory: schema.issues.statusCategory,
  projectKey: schema.projects.key,
}

const relativeLink = function relativeLink(
  row: typeof schema.issueLinks.$inferSelect,
  issueId: string,
): Pick<IssueLinkRow, 'id' | 'type' | 'linkedIssueId' | 'createdById' | 'createdAt'> {
  return {
    id: row.id,
    type: row.sourceIssueId !== issueId && row.type === 'blocks' ? 'blocked_by' : row.type,
    linkedIssueId: row.sourceIssueId === issueId ? row.targetIssueId : row.sourceIssueId,
    createdById: row.createdById,
    createdAt: row.createdAt,
  }
}

/**
 * The application supplies current linked-project visibility alongside parent authorization.
 *
 * @param {Pick<ServiceCtx, 'db' | 'workspaceId'>} scope The database and workspace containing the issue.
 * @param {string} issueId Issue whose incoming and outgoing links to read.
 * @param {SQL} [visibility] Current visibility predicate for linked projects.
 * @returns {Effect.Effect<IssueLinkRow[], DataQueryError>} Links visible to the caller in creation order.
 */
export const listLinksForIssue = function listLinksForIssue(
  scope: Pick<ServiceCtx, 'db' | 'workspaceId'>,
  issueId: string,
  visibility?: SQL,
): Effect.Effect<IssueLinkRow[], DataQueryError> {
  return queryEffect('listLinksForIssue', async (): Promise<IssueLinkRow[]> => {
    const { db, workspaceId } = scope
    const orm = drizzle(db, { schema })
    const touchesIssue = or(eq(schema.issueLinks.sourceIssueId, issueId), eq(schema.issueLinks.targetIssueId, issueId))
    const rows = await orm
      .select()
      .from(schema.issueLinks)
      .where(and(eq(schema.issueLinks.workspaceId, workspaceId), touchesIssue))
      .orderBy(asc(schema.issueLinks.createdAt))
    const enriched = rows.map((row) => relativeLink(row, issueId))
    if (Array.isArrayEmpty(enriched)) {
      return []
    }
    const linkedIds = [...new Set(enriched.map((link) => link.linkedIssueId))]
    const issueRows = await orm
      .select(linkedIssueColumns)
      .from(schema.issues)
      .leftJoin(schema.projects, eq(schema.issues.projectId, schema.projects.id))
      .where(
        and(
          sql`${schema.issues.id} IN (SELECT value FROM json_each(${JSON.stringify(linkedIds)}))`,
          eq(schema.issues.workspaceId, workspaceId),
          visibility,
        ),
      )
    const byId = new Map(issueRows.map((row) => [row.id, row]))
    return enriched
      .filter((link) => !visibility || byId.has(link.linkedIssueId))
      .map((link) => {
        const linked = byId.get(link.linkedIssueId)
        return {
          id: link.id,
          type: link.type,
          linkedIssueId: link.linkedIssueId,
          linkedIssueTitle: linked?.title ?? '',
          linkedIssueNumber: linked?.number ?? MISSING_LINKED_ISSUE_NUMBER,
          linkedIssueProjectKey: linked?.projectKey ?? '',
          linkedIssueStatusCategory: linked?.statusCategory ?? '',
          createdById: link.createdById,
          createdAt: link.createdAt,
        }
      })
  })
}
