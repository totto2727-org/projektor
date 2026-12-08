import { and, eq, sql } from 'drizzle-orm'
import type { Types } from 'effect'
import { Effect, Function, Iterable, Option, Predicate } from 'effect'
import { SecureRandom } from 'effect/crypto'
import { z } from 'zod'

import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { BooleanQueryParam, IdSchema } from '#contracts/inputs/common.ts'
import { CreateProjectSchema, UpdateProjectSchema } from '#contracts/inputs/projects.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { drizzle, schema } from '#db'
import * as data from '#services'
import type { Project as ProjectRow, ProjectSummary as ProjectSummaryRow } from '#services/projects.ts'

import { effectiveProjectRole, isWorkspaceAdmin, visibleProjectPredicate } from './access.ts'
import { insertActivity, recordActivity } from './activity.ts'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import { deleteR2Keys } from './r2-delete.ts'
import type { ServiceCtx } from './types.ts'
import { createWorkspaceCatalogCache } from './workspace-catalog-cache.ts'

interface ProjectIdentity {
  id: string
  name: string
  key: string
  slug: string
}
type CreatedProject = Types.Simplify<ProjectIdentity>
type Project = Omit<ProjectRow, 'description' | 'agentWipLimit' | 'slug' | 'archivedAt'> & {
  description?: string
  agentWipLimit?: number
  slug?: string
  archivedAt?: number
}
type ProjectSummary = Omit<ProjectSummaryRow, 'description' | 'slug' | 'archived_at'> & {
  description?: string
  slug?: string
  archived_at?: number
}

const readProject = function readProject({
  description,
  agentWipLimit,
  slug,
  archivedAt,
  ...row
}: ProjectRow): Project {
  return {
    ...row,
    ...(Predicate.isNullish(description) ? undefined : { description }),
    ...(Predicate.isNullish(agentWipLimit) ? undefined : { agentWipLimit }),
    ...(Predicate.isNullish(slug) ? undefined : { slug }),
    ...(Predicate.isNullish(archivedAt) ? undefined : { archivedAt }),
  }
}

const projectsCache = createWorkspaceCatalogCache('projects', data.listProjects)
const invalidateProjectsCache = projectsCache.invalidate

const ListProjectsOptionsSchema = z.object({ includeArchived: BooleanQueryParam.optional() }).optional()

const listCachedActiveProjects = projectsCache.list

const projectUuid = SecureRandom.SecureRandom.use((service) => service.uuidV4())

export const listProjects = Effect.fn('listProjects')(function* (
  ctx: ServiceCtx,
  opts?: unknown,
): Effect.fn.Return<Project[], unknown> {
  const parsed = ListProjectsOptionsSchema.safeParse(opts)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(z.flattenError(parsed.error)))
  }
  // PROJ-311: owner/admin share the cached workspace list; others get an uncached per-user set.
  const visible = visibleProjectPredicate(ctx, schema.projects.id)
  const includeArchived = parsed.data?.includeArchived ?? false
  const options = visible ? { includeArchived, visibility: visible } : { includeArchived }
  const rows =
    !visible && !includeArchived
      ? yield* listCachedActiveProjects(ctx)
      : yield* data.listProjects(ctx.db, ctx.workspaceId, options)
  return rows.map((row) => readProject(row))
})

export const listProjectsAcrossWorkspaces = Effect.fn('listProjectsAcrossWorkspaces')(function* (
  userId: string,
  db: D1Database,
  includeArchived?: boolean,
): Effect.fn.Return<ProjectSummary[], unknown> {
  /*
   * PROJ-311: The shared application policy supplies visibility. The generic query
   * still evaluates it within the user's workspace memberships.
   */
  const visibility = data.projectSummaryVisibility(userId)
  const rows = yield* data.listProjectSummaries(db, userId, { visibility, includeArchived: includeArchived ?? false })
  return rows.map(({ description, slug, archived_at, ...row }) => {
    const project: ProjectSummary = row
    if (Predicate.isNotNullish(description)) {
      project.description = description
    }
    if (Predicate.isNotNullish(slug)) {
      project.slug = slug
    }
    if (Predicate.isNotNullish(archived_at)) {
      project.archived_at = archived_at
    }
    return project
  })
})

const PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9]*$/u

export const resolveProjectKey = Effect.fn('resolveProjectKey')(function* (
  ctx: ServiceCtx,
  param: string,
): Effect.fn.Return<string, unknown> {
  if (!PROJECT_KEY_PATTERN.test(param)) {
    return param
  }

  const row = yield* data.findProjectIdByKey(ctx.db, ctx.workspaceId, param)
  if (!row) {
    return yield* Effect.fail(new NotFoundError('Project not found'))
  }
  return row.id
})

export const resolveVisibleProject = Effect.fn('resolveVisibleProject')(function* (ctx: ServiceCtx, param: string) {
  if (!PROJECT_KEY_PATTERN.test(param)) {
    return param
  }

  const row = yield* data.findProjectIdByKey(ctx.db, ctx.workspaceId, param)
  if (
    !row ||
    (!isWorkspaceAdmin(ctx.role) &&
      Predicate.isNullish(yield* Effect.promise(async () => effectiveProjectRole(ctx, row.id))))
  ) {
    return yield* projectUuid
  }
  return row.id
})

export const getProject = Effect.fn('getProject')(function* (
  ctx: ServiceCtx,
  id: string,
): Effect.fn.Return<Project, unknown> {
  const project = yield* data.findProjectById(ctx.db, ctx.workspaceId, id)
  if (!project) {
    return yield* Effect.fail(new NotFoundError('Project not found'))
  }

  // PROJ-311: default-deny — a non-admin without a grant 404s (existence hidden).
  if (
    !isWorkspaceAdmin(ctx.role) &&
    Predicate.isNullish(yield* Effect.promise(async () => effectiveProjectRole(ctx, id)))
  ) {
    return yield* Effect.fail(new NotFoundError('Project not found'))
  }
  return readProject(project)
})

/*
 * PROJ-376: pretty project URLs (/projects/view/<slug>) resolve here instead of
 * the UUID route. Same visibility rules as getProject.
 */
export const getProjectBySlug = Effect.fn('getProjectBySlug')(function* (
  ctx: ServiceCtx,
  slug: string,
): Effect.fn.Return<Project, unknown> {
  const project = yield* data.findProjectBySlug(ctx.db, ctx.workspaceId, slug)
  if (!project) {
    return yield* Effect.fail(new NotFoundError('Project not found'))
  }

  if (
    !isWorkspaceAdmin(ctx.role) &&
    Predicate.isNullish(yield* Effect.promise(async () => effectiveProjectRole(ctx, project.id)))
  ) {
    return yield* Effect.fail(new NotFoundError('Project not found'))
  }
  return readProject(project)
})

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
const generateUniqueSlug = Effect.fn('generateUniqueSlug')(function* (
  orm: ReturnType<typeof drizzle>,
  workspaceId: string,
  name: string,
) {
  const base = slugify(name)
  const firstAttempt = 1
  const candidates = Iterable.map(Iterable.range(firstAttempt), (attempt) =>
    attempt === firstAttempt ? base : `${base}-${attempt}`,
  )
  const free = yield* Effect.findFirst(candidates, (candidate) =>
    Effect.promise(async () => {
      const existing = await orm
        .select({ id: schema.projects.id })
        .from(schema.projects)
        .where(and(eq(schema.projects.workspaceId, workspaceId), eq(schema.projects.slug, candidate)))
        .get()
      return !existing
    }),
  )
  // The unbounded candidate sequence ends only when a query finds a free slug.
  return Option.getOrThrow(free)
})

export const createProject = Effect.fn('createProject')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<CreatedProject, unknown, SecureRandom.SecureRandom> {
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    return yield* Effect.fail(new ForbiddenError())
  }

  const parsed = CreateProjectSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(z.flattenError(parsed.error)))
  }

  const { name, key, description, agentWipLimit } = parsed.data

  const orm = drizzle(ctx.db, { schema })
  const existing = yield* Effect.promise(async () =>
    orm
      .select({ id: schema.projects.id })
      .from(schema.projects)
      .where(and(eq(schema.projects.workspaceId, ctx.workspaceId), eq(schema.projects.key, key)))
      .get(),
  )
  if (existing) {
    return yield* Effect.fail(new ConflictError(`Project key ${key} already exists`))
  }

  const id = yield* projectUuid
  const now = currentEpochSeconds()
  const slug = yield* generateUniqueSlug(orm, ctx.workspaceId, name)

  yield* Effect.promise(async () =>
    orm.insert(schema.projects).values(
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
    ),
  )

  yield* insertActivity(ctx, { action: 'created', entityId: id, entityType: 'project' })
  yield* Effect.promise(async () => invalidateProjectsCache(ctx))
  return fieldsInOrder([
    ['id', id],
    ['name', name],
    ['key', key],
    ['slug', slug],
  ])
}, Effect.uninterruptible)

export const updateProject = Effect.fn('updateProject')(function* (
  ctx: ServiceCtx,
  id: string,
  input: unknown,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    return yield* Effect.fail(new ForbiddenError())
  }

  const parsed = UpdateProjectSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(z.flattenError(parsed.error)))
  }

  const now = currentEpochSeconds()

  const { archived, clear, ...fields } = parsed.data
  const archivedAt = archived === true ? now : undefined

  const orm = drizzle(ctx.db, { schema })
  const existing = yield* Effect.tryPromise({
    catch: Function.identity,
    try: async () =>
      orm
        .select({ id: schema.projects.id })
        .from(schema.projects)
        .where(and(eq(schema.projects.id, id), eq(schema.projects.workspaceId, ctx.workspaceId)))
        .get(),
  })
  if (!existing) {
    return yield* Effect.fail(new NotFoundError('Project not found'))
  }

  yield* Effect.tryPromise({
    catch: Function.identity,
    try: async () =>
      orm
        .update(schema.projects)
        .set({
          ...fields,
          agentWipLimit: clear ? sql`NULL` : fields.agentWipLimit,
          archivedAt: Predicate.isNullish(archived) ? undefined : (archivedAt ?? sql`NULL`),
          updatedAt: now,
        })
        .where(and(eq(schema.projects.id, id), eq(schema.projects.workspaceId, ctx.workspaceId))),
  })

  const diff = Predicate.isNullish(archivedAt) ? parsed.data : { ...parsed.data, archivedAt }
  yield* Effect.tryPromise({
    catch: Function.identity,
    try: async () => recordActivity(ctx, { action: 'updated', diff, entityId: id, entityType: 'project' }),
  })
  yield* Effect.tryPromise({ catch: Function.identity, try: async () => invalidateProjectsCache(ctx) })

  return { ok: true }
}, Effect.uninterruptible)

// ?1 = project id, ?2 = workspace id in every statement below.
const ISSUES_OF_PROJECT = 'SELECT id FROM issues WHERE project_id = ?1 AND workspace_id = ?2'
const PAGES_OF_PROJECT = 'SELECT id FROM wiki_pages WHERE project_id = ?1 AND workspace_id = ?2'

/*
 * PROJ-819: explicit cleanup for deleteProject, children before parents. Mirrors
 * deleteIssue's per-issue list (PROJ-922) and the wiki purge's per-page list.
 */
const PROJECT_CLEANUP_SQL: string[] = [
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

export const deleteProject = Effect.fn('deleteProject')(function* (
  ctx: ServiceCtx,
  id: string,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  const idCheck = IdSchema.safeParse(id)
  if (!idCheck.success) {
    const { formErrors } = z.flattenError(idCheck.error)
    return yield* Effect.fail(new ValidationError(validationIssues(formErrors)))
  }
  if (ctx.role !== 'owner') {
    return yield* Effect.fail(new ForbiddenError())
  }

  const orm = drizzle(ctx.db, { schema })
  const project = yield* Effect.tryPromise({
    catch: Function.identity,
    try: async () =>
      orm
        .select({ id: schema.projects.id })
        .from(schema.projects)
        .where(and(eq(schema.projects.id, id), eq(schema.projects.workspaceId, ctx.workspaceId)))
        .get(),
  })
  if (!project) {
    return yield* Effect.fail(new NotFoundError('Project not found'))
  }

  /*
   * PROJ-819/918: D1 doesn't guarantee the FK cascades the schema declares (PROJ-407),
   * and several references have no FK at all (FTS mirrors, R2 objects, other projects'
   * links into this one). Clean everything up explicitly. Every statement is set-based
   * (subqueries keyed on the project), so the statement and bound-parameter counts stay
   * constant however large the project is; the whole thing is one atomic batch. R2
   * objects are listed first and deleted only after the batch commits.
   */
  const queryResult = yield* Effect.tryPromise({
    catch: Function.identity,
    try: async () =>
      ctx.db
        .prepare(
          `SELECT r2_key AS k FROM attachments
				 WHERE workspace_id = ?2 AND kind = 'file' AND r2_key IS NOT NULL AND (
				   (entity_type = 'issue' AND entity_id IN (${ISSUES_OF_PROJECT}))
				   OR (entity_type = 'wiki_page' AND entity_id IN (${PAGES_OF_PROJECT})))`,
        )
        .bind(id, ctx.workspaceId)
        .all<{ k: string }>(),
  })
  const r2Keys = queryResult.results.map((result) => result.k)

  yield* Effect.tryPromise({
    catch: Function.identity,
    try: async () =>
      ctx.db.batch(
        PROJECT_CLEANUP_SQL.map((query) =>
          query.includes('?2') ? ctx.db.prepare(query).bind(id, ctx.workspaceId) : ctx.db.prepare(query).bind(id),
        ),
      ),
  })

  yield* Effect.tryPromise({
    catch: Function.identity,
    try: async () =>
      deleteR2Keys(ctx.r2, r2Keys, (failure) => {
        hostDiagnostics.error('deleteProject: R2 cleanup failed', { id, err: String(failure) })
      }),
  })

  yield* Effect.tryPromise({
    catch: Function.identity,
    try: async () => recordActivity(ctx, { action: 'deleted', entityId: id, entityType: 'project' }),
  })
  yield* Effect.tryPromise({ catch: Function.identity, try: async () => invalidateProjectsCache(ctx) })
  return { ok: true }
}, Effect.uninterruptible)
