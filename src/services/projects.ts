import { Effect } from 'effect'

import { d1Queries, runDynamicD1All } from '#db/reylo.ts'
import type { SqlPredicate } from '#db/reylo.ts'

import type { DataQueryError } from './errors.ts'
import findProjectByIdSql from './sql/find-project-by-id.sql'
import findProjectBySlugSql from './sql/find-project-by-slug.sql'
import findProjectIdByKeySql from './sql/find-project-id-by-key.sql'
import type { Project, ProjectListOptions, ProjectSummary, ProjectSummaryVisibility } from './types.ts'

export type { Project, ProjectListOptions, ProjectSummary, ProjectSummaryVisibility } from './types.ts'

const PROJECT_SELECT_COLUMNS = `id,
  workspace_id AS workspaceId,
  name,
  key,
  slug,
  description,
  archived_at AS archivedAt,
  agent_wip_limit AS agentWipLimit,
  created_at AS createdAt,
  updated_at AS updatedAt`

export const projectSummaryVisibility = function projectSummaryVisibility(userId: string): ProjectSummaryVisibility {
  return {
    bindings: [userId],
    sql: `wm.role IN ('owner','admin') OR EXISTS (
      SELECT 1 FROM user_group_members ugm
      JOIN group_project_grants gpg ON gpg.group_id = ugm.group_id
      WHERE ugm.user_id = ? AND gpg.project_id = p.id)`,
  }
}

export const listProjects = function listProjects(
  db: D1Database,
  workspaceId: string,
  opts?: ProjectListOptions,
): Effect.Effect<Project[], DataQueryError> {
  const clauses = ['projects.workspace_id = ?']
  const params: unknown[] = [workspaceId]
  if (opts?.visibility) {
    clauses.push(`(${opts.visibility.sql})`)
    params.push(...opts.visibility.params)
  }
  if (opts?.includeArchived !== true) {
    clauses.push('projects.archived_at IS NULL')
  }
  const statement: SqlPredicate = {
    params,
    sql: `SELECT ${PROJECT_SELECT_COLUMNS} FROM projects WHERE ${clauses.join(' AND ')} ORDER BY projects.name ASC`,
  }
  return runDynamicD1All<Project>(db, 'listProjects', statement)
}

export const findProjectById = function findProjectById(
  db: D1Database,
  workspaceId: string,
  id: string,
): Effect.Effect<Project | undefined, DataQueryError> {
  return d1Queries(db)
    .run('findProjectById', findProjectByIdSql, { id, workspaceId })
    .pipe(Effect.map((row) => row ?? undefined))
}

export const findProjectBySlug = function findProjectBySlug(
  db: D1Database,
  workspaceId: string,
  slug: string,
): Effect.Effect<Project | undefined, DataQueryError> {
  return d1Queries(db)
    .run('findProjectBySlug', findProjectBySlugSql, { slug, workspaceId })
    .pipe(Effect.map((row) => row ?? undefined))
}

export const findProjectIdByKey = function findProjectIdByKey(
  db: D1Database,
  workspaceId: string,
  key: string,
): Effect.Effect<{ id: string } | undefined, DataQueryError> {
  return d1Queries(db)
    .run('findProjectIdByKey', findProjectIdByKeySql, { key, workspaceId })
    .pipe(Effect.map((row) => row ?? undefined))
}

export const listProjectSummaries = function listProjectSummaries(
  db: D1Database,
  userId: string,
  {
    visibility,
    includeArchived = false,
  }: Pick<ProjectListOptions, 'includeArchived'> & { visibility: ProjectSummaryVisibility },
): Effect.Effect<ProjectSummary[], DataQueryError> {
  const statement: SqlPredicate = {
    params: [userId, ...visibility.bindings],
    sql: `SELECT
        p.id,
        p.name,
        p.key,
        p.slug,
        p.description,
        p.archived_at,
        p.created_at,
        p.updated_at,
        w.id   AS workspace_id,
        w.name AS workspace_name,
        w.slug AS workspace_slug,
        COUNT(CASE WHEN COALESCE(NULLIF(i.status_category, ''), i.status) NOT IN ('done','cancelled') THEN 1 END)
          AS open_issue_count,
        COUNT(CASE WHEN COALESCE(NULLIF(i.status_category, ''), i.status) NOT IN ('done','cancelled')
                     AND i.status = 'backlog' THEN 1 END)
          AS backlog_issue_count
      FROM projects p
      JOIN workspaces w         ON w.id  = p.workspace_id
      JOIN workspace_members wm ON wm.workspace_id = p.workspace_id AND wm.user_id = ?
      LEFT JOIN issues i        ON i.project_id = p.id
      WHERE (${visibility.sql})
        ${includeArchived ? '' : 'AND p.archived_at IS NULL'}
      GROUP BY p.id, p.name, p.key, p.slug, p.description, p.archived_at, p.created_at, p.updated_at,
               w.id, w.name, w.slug
      ORDER BY w.slug, p.name`,
  }
  return runDynamicD1All<ProjectSummary>(db, 'listProjectSummaries', statement)
}
