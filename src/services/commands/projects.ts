import { and, eq } from 'drizzle-orm'
import type { Types } from 'effect'
import { Array, Predicate, Effect, Number, Option } from 'effect'
import { z } from 'zod'

import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { BooleanQueryParam, IdSchema } from '#contracts/inputs/common.ts'
import { CreateProjectSchema, UpdateProjectSchema } from '#contracts/inputs/projects.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { drizzle, schema } from '#db'
import * as data from '#services'
import type { Project, ProjectSummary } from '#services/projects.ts'

import { effectiveProjectRole, isWorkspaceAdmin, visibleProjectPredicate } from './access.ts'
import { recordActivity } from './activity.ts'
import * as cache from './cache.ts'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import { deleteR2Keys } from './r2-delete.ts'
import type { ServiceCtx } from './types.ts'

interface ProjectIdentity {
  id: ReturnType<typeof crypto.randomUUID>
  name: string
  key: string
  slug: string
}
type CreatedProject = Types.Simplify<ProjectIdentity>

const WS_META_TTL = 60
const WS_META_LOCAL_TTL_MS = 5000
const PROJECTS_CACHE_KEY = (workspaceId: string): string => `ws-meta:${workspaceId}:projects`
const localCache = cache.createLocalCache<unknown[]>(WS_META_LOCAL_TTL_MS)

const invalidateProjectsCache = async function invalidateProjectsCache(ctx: ServiceCtx): Promise<void> {
  const cacheKey = PROJECTS_CACHE_KEY(ctx.workspaceId)
  await cache.invalidate(ctx.kv, cacheKey)
  localCache.invalidate(cacheKey)
}

const ListProjectsOptionsSchema = z.object({ includeArchived: BooleanQueryParam.optional() })

const listCachedActiveProjects = async function listCachedActiveProjects(ctx: ServiceCtx): Promise<unknown[]> {
  const cacheKey = PROJECTS_CACHE_KEY(ctx.workspaceId)
  const local = localCache.get(cacheKey)
  if (local) {
    return local
  }
  const cached = await cache.get<unknown[]>(ctx.kv, cacheKey)
  if (cached) {
    localCache.set(cacheKey, cached)
    return cached
  }
  const result = await Effect.runPromise(data.listProjects(ctx.db, ctx.workspaceId))
  await cache.set(ctx.kv, cacheKey, result, WS_META_TTL)
  localCache.set(cacheKey, result)
  return result
}

export const listProjects = async function listProjects(ctx: ServiceCtx, opts: unknown = {}): Promise<unknown[]> {
  const parsed = ListProjectsOptionsSchema.safeParse(opts)
  if (!parsed.success) {
    throw new ValidationError(z.flattenError(parsed.error))
  }
  // PROJ-311: owner/admin share the cached workspace list; others get an uncached per-user set.
  const visible = visibleProjectPredicate(ctx, schema.projects.id)
  const includeArchived = parsed.data.includeArchived ?? false
  if (!visible) {
    if (includeArchived) {
      return Effect.runPromise(data.listProjects(ctx.db, ctx.workspaceId, { includeArchived }))
    }
    return listCachedActiveProjects(ctx)
  }

  return Effect.runPromise(
    data.listProjects(ctx.db, ctx.workspaceId, {
      includeArchived,
      visibility: visible,
    }),
  )
}

export type { ProjectSummary } from '#services/projects.ts'

export const listProjectsAcrossWorkspaces = async function listProjectsAcrossWorkspaces(
  userId: string,
  db: D1Database,
  includeArchived = false,
): Promise<ProjectSummary[]> {
  /*
   * PROJ-311: this app owns the role/grant policy. The shared query only
   * evaluates the explicitly supplied predicate within the user's memberships.
   */
  const visibility: data.ProjectSummaryVisibility = {
    sql: `wm.role IN ('owner','admin')
         OR EXISTS (
              SELECT 1 FROM user_group_members ugm
              JOIN group_project_grants gpg ON gpg.group_id = ugm.group_id
              WHERE ugm.user_id = ? AND gpg.project_id = p.id)`,
    bindings: [userId],
  }
  return Effect.runPromise(data.listProjectSummaries(db, userId, visibility, includeArchived))
}

const PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9]*$/u

const findProjectIdByKeyInWorkspace = async function findProjectIdByKeyInWorkspace(
  ctx: ServiceCtx,
  key: string,
): Promise<{ id: string } | undefined> {
  return Effect.runPromise(data.findProjectIdByKey(ctx.db, ctx.workspaceId, key))
}

export const resolveProjectIdParam = async function resolveProjectIdParam(
  ctx: ServiceCtx,
  param: string,
): Promise<string> {
  if (!PROJECT_KEY_PATTERN.test(param)) {
    return param
  }

  const row = await findProjectIdByKeyInWorkspace(ctx, param)
  if (!row) {
    throw new NotFoundError('Project not found')
  }
  return row.id
}

export const resolveVisibleProjectIdParam = async function resolveVisibleProjectIdParam(
  ctx: ServiceCtx,
  param: string,
): Promise<string> {
  if (!PROJECT_KEY_PATTERN.test(param)) {
    return param
  }

  const row = await findProjectIdByKeyInWorkspace(ctx, param)
  if (
    !row ||
    (!isWorkspaceAdmin(ctx.role) && Predicate.isNullish(await effectiveProjectRole(ctx, row.id)))
  ) {
    return crypto.randomUUID()
  }
  return row.id
}

export const getProject = async function getProject(ctx: ServiceCtx, id: string): Promise<Project> {
  const project = await Effect.runPromise(data.findProjectById(ctx.db, ctx.workspaceId, id))
  if (!project) {
    throw new NotFoundError('Project not found')
  }

  // PROJ-311: default-deny — a non-admin without a grant 404s (existence hidden).
  if (!isWorkspaceAdmin(ctx.role) && Predicate.isNullish(await effectiveProjectRole(ctx, id))) {
    throw new NotFoundError('Project not found')
  }
  return project
}

/*
 * PROJ-376: pretty project URLs (/projects/view/<slug>) resolve here instead of
 * the UUID route. Same visibility rules as getProject.
 */
export const getProjectBySlug = async function getProjectBySlug(ctx: ServiceCtx, slug: string): Promise<Project> {
  const project = await Effect.runPromise(data.findProjectBySlug(ctx.db, ctx.workspaceId, slug))
  if (!project) {
    throw new NotFoundError('Project not found')
  }

  if (!isWorkspaceAdmin(ctx.role) && Predicate.isNullish(await effectiveProjectRole(ctx, project.id))) {
    throw new NotFoundError('Project not found')
  }
  return project
}

const slugify = function slugify(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/gu, '-')
      .replaceAll(/^-+|-+$/gu, '') || 'project'
  )
}

/*
 * Generates a workspace-unique slug from the project name, appending -2, -3, ...
 * on collision. Bounded query count: at most one SELECT per candidate tried.
 */
const generateUniqueSlug = async function generateUniqueSlug(
  orm: ReturnType<typeof drizzle>,
  workspaceId: string,
  name: string,
): Promise<string> {
  const base = slugify(name)
  const firstAttempt = 1
  // oxlint-disable-next-line rules/no-for-loops -- Try the base slug then ascending suffixes, stopping at the first available name.
  for (let attempt = firstAttempt; ; attempt = Number.increment(attempt)) {
    const candidate = attempt === firstAttempt ? base : `${base}-${attempt}`
    // oxlint-disable-next-line eslint/no-await-in-loop -- Issue the next SELECT only if this candidate already exists in the workspace.
    const existing = await orm
      .select({ id: schema.projects.id })
      .from(schema.projects)
      .where(and(eq(schema.projects.workspaceId, workspaceId), eq(schema.projects.slug, candidate)))
      .get()
    if (!existing) {
      return candidate
    }
  }
}

export const createProject = async function createProject(ctx: ServiceCtx, input: unknown): Promise<CreatedProject> {
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    throw new ForbiddenError()
  }

  const parsed = CreateProjectSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(z.flattenError(parsed.error))
  }

  const { name, key, description, agentWipLimit } = parsed.data

  const orm = drizzle(ctx.db, { schema })
  const existing = await orm
    .select({ id: schema.projects.id })
    .from(schema.projects)
    .where(and(eq(schema.projects.workspaceId, ctx.workspaceId), eq(schema.projects.key, key)))
    .get()
  if (existing) {
    throw new ConflictError(`Project key ${key} already exists`)
  }

  const id = crypto.randomUUID()
  const now = currentEpochSeconds()
  const slug = await generateUniqueSlug(orm, ctx.workspaceId, name)

  await orm.insert(schema.projects).values(
    fieldsInOrder([
      ['id', id],
      ['workspaceId', ctx.workspaceId],
      ['name', name],
      ['key', key],
      ['slug', slug],
      ['description', description],
      ['agentWipLimit', agentWipLimit],
      ['createdAt', now],
      ['updatedAt', now],
    ]),
  )

  await recordActivity(ctx, { action: 'created', entityId: id, entityType: 'project' })
  await invalidateProjectsCache(ctx)
  return fieldsInOrder([
    ['id', id],
    ['name', name],
    ['key', key],
    ['slug', slug],
  ])
}

const projectChanges = function projectChanges(
  input: z.infer<typeof UpdateProjectSchema>,
  now: number,
): Record<string, unknown> {
  const changes: Record<string, unknown> = {}
  if (Predicate.isNotNullish(input.name)) {
    changes.name = input.name
  }
  if (Predicate.isNotNullish(input.key)) {
    changes.key = input.key
  }
  if (Predicate.isNotNullish(input.description)) {
    changes.description = input.description
  }
  const agentWipLimit = Option.fromUndefinedOr(input.agentWipLimit)
  if (Option.isSome(agentWipLimit)) {
    changes.agentWipLimit = agentWipLimit.value
  }
  if (Predicate.isNotNullish(input.archived)) {
    changes.archivedAt = input.archived ? now : null
  }

  if (Array.isArrayEmpty(Object.keys(changes))) {
    throw new ValidationError(validationIssues(['Nothing to update'], {}))
  }

  return changes
}

export const updateProject = async function updateProject(
  ctx: ServiceCtx,
  id: string,
  input: unknown,
): Promise<{ ok: boolean }> {
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    throw new ForbiddenError()
  }

  const parsed = UpdateProjectSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(z.flattenError(parsed.error))
  }

  const now = currentEpochSeconds()

  const diff = projectChanges(parsed.data, now)

  const orm = drizzle(ctx.db, { schema })
  const existing = await orm
    .select({ id: schema.projects.id })
    .from(schema.projects)
    .where(and(eq(schema.projects.id, id), eq(schema.projects.workspaceId, ctx.workspaceId)))
    .get()
  if (!existing) {
    throw new NotFoundError('Project not found')
  }

  await orm
    .update(schema.projects)
    .set({ ...diff, updatedAt: now })
    .where(and(eq(schema.projects.id, id), eq(schema.projects.workspaceId, ctx.workspaceId)))

  await recordActivity(ctx, { action: 'updated', diff, entityId: id, entityType: 'project' })
  await invalidateProjectsCache(ctx)

  return { ok: true }
}

// ?1 = project id, ?2 = workspace id in every statement below.
const ISSUES_OF_PROJECT = 'SELECT id FROM issues WHERE project_id = ?1 AND workspace_id = ?2'
const PAGES_OF_PROJECT = 'SELECT id FROM wiki_pages WHERE project_id = ?1 AND workspace_id = ?2'

/*
 * PROJ-819: explicit cleanup for deleteProject, children before parents. Mirrors
 * deleteIssue's per-issue list (PROJ-922) and the wiki purge's per-page list.
 */
const PROJECT_CLEANUP_SQL: Readonly<string[]> = [
  // Issue dependents.
  `DELETE FROM issues_fts WHERE workspace_id = ?2 AND issue_id IN (${ISSUES_OF_PROJECT})`,
  `DELETE FROM issue_comments WHERE issue_id IN (${ISSUES_OF_PROJECT})`,
  `DELETE FROM issue_links WHERE source_issue_id IN (${ISSUES_OF_PROJECT}) OR target_issue_id IN (${ISSUES_OF_PROJECT})`,
  `DELETE FROM custom_field_values WHERE issue_id IN (${ISSUES_OF_PROJECT})
	   OR field_id IN (SELECT id FROM custom_field_definitions WHERE project_id = ?1 AND workspace_id = ?2)`,
  `DELETE FROM issue_file_claims WHERE issue_id IN (${ISSUES_OF_PROJECT})`,
  `DELETE FROM issue_leases WHERE issue_id IN (${ISSUES_OF_PROJECT})`,
  `DELETE FROM claim_conflicts WHERE rejected_issue_id IN (${ISSUES_OF_PROJECT}) OR holding_issue_id IN (${ISSUES_OF_PROJECT})`,
  `DELETE FROM wip_cap_denials WHERE project_id = ?1 AND workspace_id = ?2`,
  `DELETE FROM issue_gate_rejections WHERE issue_id IN (${ISSUES_OF_PROJECT})`,
  `DELETE FROM share_tokens WHERE workspace_id = ?2 AND issue_id IN (${ISSUES_OF_PROJECT})`,
  `DELETE FROM attachments WHERE workspace_id = ?2 AND entity_type = 'issue' AND entity_id IN (${ISSUES_OF_PROJECT})`,
  `UPDATE agent_sessions SET issue_id = NULL WHERE workspace_id = ?2 AND issue_id IN (${ISSUES_OF_PROJECT})`,
  `UPDATE feedback SET linked_issue_id = NULL WHERE workspace_id = ?2 AND linked_issue_id IN (${ISSUES_OF_PROJECT})`,
  // Issues in other projects parented under one of these.
  `UPDATE issues SET parent_id = NULL WHERE workspace_id = ?2 AND project_id <> ?1 AND parent_id IN (${ISSUES_OF_PROJECT})`,
  // Wiki page dependents.
  `DELETE FROM wiki_fts WHERE rowid IN (SELECT search_rowid FROM wiki_pages WHERE project_id = ?1 AND workspace_id = ?2)`,
  `DELETE FROM wiki_revisions WHERE page_id IN (${PAGES_OF_PROJECT})`,
  `DELETE FROM wiki_draft_heads WHERE page_id IN (${PAGES_OF_PROJECT})`,
  `DELETE FROM wiki_drafts WHERE page_id IN (${PAGES_OF_PROJECT})`,
  `DELETE FROM wiki_watchers WHERE page_id IN (${PAGES_OF_PROJECT})`,
  `DELETE FROM wiki_notifications WHERE page_id IN (${PAGES_OF_PROJECT})`,
  `DELETE FROM wiki_redirects WHERE page_id IN (${PAGES_OF_PROJECT})`,
  `DELETE FROM wiki_links WHERE source_page_id IN (${PAGES_OF_PROJECT})`,
  /*
   * Links from other projects into this one: re-point to another live page they still
   * match (outside this project), else unresolve — same rule as a wiki purge (PROJ-814).
   */
  `UPDATE wiki_links SET target_page_id = (
	   SELECT p.id FROM wiki_pages p
	   WHERE p.workspace_id = ?2 AND p.deleted_at IS NULL AND (p.project_id IS NULL OR p.project_id <> ?1)
	     AND ((COALESCE(wiki_links.target_kind, 'title') = 'title' AND p.title_fold = wiki_links.target_fold)
	       OR (wiki_links.target_kind = 'slug' AND p.slug = wiki_links.target_text))
	   ORDER BY p.created_at, p.id LIMIT 1)
	 WHERE workspace_id = ?2 AND target_page_id IN (${PAGES_OF_PROJECT})`,
  `DELETE FROM attachments WHERE workspace_id = ?2 AND entity_type = 'wiki_page' AND entity_id IN (${PAGES_OF_PROJECT})`,
  // Find wiki_ref attachments elsewhere pointing at this project's pages (the FK column).
  `DELETE FROM attachments WHERE workspace_id = ?2 AND linked_wiki_page_id IN (${PAGES_OF_PROJECT})`,
  // Project-level rows.
  'DELETE FROM sprints WHERE project_id = ?1 AND workspace_id = ?2',
  'DELETE FROM group_project_grants WHERE project_id = ?1',
  'DELETE FROM feedback WHERE project_id = ?1 AND workspace_id = ?2',
  'DELETE FROM feedback_sources WHERE project_id = ?1 AND workspace_id = ?2',
  'DELETE FROM custom_field_definitions WHERE project_id = ?1 AND workspace_id = ?2',
  // Then the parents.
  'DELETE FROM issues WHERE project_id = ?1 AND workspace_id = ?2',
  'DELETE FROM wiki_pages WHERE project_id = ?1 AND workspace_id = ?2',
  'DELETE FROM projects WHERE id = ?1 AND workspace_id = ?2',
]

export const deleteProject = async function deleteProject(ctx: ServiceCtx, id: string): Promise<{ ok: boolean }> {
  const idCheck = IdSchema.safeParse(id)
  if (!idCheck.success) {
    throw new ValidationError(validationIssues(z.flattenError(idCheck.error).formErrors, {}))
  }
  if (ctx.role !== 'owner') {
    throw new ForbiddenError()
  }

  const orm = drizzle(ctx.db, { schema })
  const project = await orm
    .select({ id: schema.projects.id })
    .from(schema.projects)
    .where(and(eq(schema.projects.id, id), eq(schema.projects.workspaceId, ctx.workspaceId)))
    .get()
  if (!project) {
    throw new NotFoundError('Project not found')
  }

  /*
   * PROJ-819/918: D1 doesn't guarantee the FK cascades the schema declares (PROJ-407),
   * and several references have no FK at all (FTS mirrors, R2 objects, other projects'
   * links into this one). Clean everything up explicitly. Every statement is set-based
   * (subqueries keyed on the project), so the statement and bound-parameter counts stay
   * constant however large the project is; the whole thing is one atomic batch. R2
   * objects are listed first and deleted only after the batch commits.
   */
  const queryResult = await ctx.db
    .prepare(
      `SELECT r2_key AS k FROM attachments
				 WHERE workspace_id = ?2 AND kind = 'file' AND r2_key IS NOT NULL AND (
				   (entity_type = 'issue' AND entity_id IN (${ISSUES_OF_PROJECT}))
				   OR (entity_type = 'wiki_page' AND entity_id IN (${PAGES_OF_PROJECT})))`,
    )
    .bind(id, ctx.workspaceId)
    .all<{ k: string }>()
  const r2Keys = queryResult.results.map((result) => result.k)

  await ctx.db.batch(
    PROJECT_CLEANUP_SQL.map((sql) =>
      sql.includes('?2') ? ctx.db.prepare(sql).bind(id, ctx.workspaceId) : ctx.db.prepare(sql).bind(id),
    ),
  )

  await deleteR2Keys(ctx.r2, r2Keys, (error) => {
    hostDiagnostics.error('deleteProject: R2 cleanup failed', { id, err: String(error) })
  })

  await recordActivity(ctx, { action: 'deleted', entityId: id, entityType: 'project' })
  await invalidateProjectsCache(ctx)
  return { ok: true }
}
