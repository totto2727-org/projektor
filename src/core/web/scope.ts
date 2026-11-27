import { String, Predicate, Array, Result, Schema } from 'effect'
import type { SchemaAST } from 'effect'

import { ScopeError } from '#contracts/errors.ts'
import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { hasSingleItem } from '#contracts/item-count.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import type { ProjectSummaryVisibility } from '#services'
import type { AuthInfo } from '#types'

const webRequestFields = {
  url: Schema.String,
  method: Schema.String,
  headers: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
}

export const WebRequestSchema = Schema.Struct(webRequestFields)
export type WebRequest = typeof WebRequestSchema.Type

const authUserFields = { id: Schema.NonEmptyString, email: Schema.NonEmptyString, name: Schema.String }

export const AuthUserSchema = Schema.Struct(authUserFields)
export type AuthUser = typeof AuthUserSchema.Type

const workspaceMembershipFields = {
  id: Schema.NonEmptyString,
  name: Schema.String,
  slug: Schema.NonEmptyString,
  role: Schema.Literals(['owner', 'admin', 'member', 'viewer']),
}

export const WorkspaceMembershipSchema = Schema.Struct(workspaceMembershipFields)
export type WorkspaceMembership = typeof WorkspaceMembershipSchema.Type

export const AuthSessionSchema = Schema.Struct({
  user: AuthUserSchema,
  workspaces: Schema.Array(WorkspaceMembershipSchema),
})
export type AuthSession = typeof AuthSessionSchema.Type

const projectSummaryFields = {
  id: Schema.NonEmptyString,
  name: Schema.String,
  key: Schema.NonEmptyString,
  slug: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
  workspace_id: Schema.NonEmptyString,
  workspace_name: Schema.String,
  workspace_slug: Schema.NonEmptyString,
  open_issue_count: Schema.Number,
  backlog_issue_count: Schema.Number,
  archived_at: Schema.NullOr(Schema.Number),
  created_at: Schema.Number,
  updated_at: Schema.Number,
}

/** The existing cross-workspace GET /api/projects response, not a new API DTO. */
export const ProjectSummarySchema = Schema.Struct(projectSummaryFields)
export type ProjectSummary = typeof ProjectSummarySchema.Type
export const ProjectCatalogSchema = Schema.Array(ProjectSummarySchema)

/** The trusted workspace role/grant predicate shared by browser project catalogs.
 *
 * @param {string} userId The authenticated user whose project grants are visible.
 * @returns {ProjectSummaryVisibility} The bound predicate for the catalog query.
 */
export const projectSummaryVisibility = function projectSummaryVisibility(userId: string): ProjectSummaryVisibility {
  return fieldsInOrder([
    [
      'sql',
      `wm.role IN ('owner','admin') OR EXISTS (
      SELECT 1 FROM user_group_members ugm
      JOIN group_project_grants gpg ON gpg.group_id = ugm.group_id
      WHERE ugm.user_id = ? AND gpg.project_id = p.id)`,
    ],
    ['bindings', [userId]],
  ])
}

const decodeAuthSessionResult = Schema.decodeUnknownResult(AuthSessionSchema)
const decodeProjectCatalogResult = Schema.decodeUnknownResult(ProjectCatalogSchema)

export const decodeAuthSession = (input: unknown, options?: SchemaAST.ParseOptions): AuthSession =>
  Result.getOrThrow(decodeAuthSessionResult(input, options))

export const decodeProjectCatalog = (
  input: unknown,
  options?: SchemaAST.ParseOptions,
): typeof ProjectCatalogSchema.Type => Result.getOrThrow(decodeProjectCatalogResult(input, options))

export type ScopeSelection =
  | Readonly<{ kind: 'global' }>
  | Readonly<{ kind: 'workspace'; workspace: WorkspaceMembership }>
  | Readonly<{
      kind: 'project'
      workspace: WorkspaceMembership
      project: ProjectSummary
    }>
  | Readonly<{
      kind: 'selection-required'
      target: 'workspace' | 'project'
      reason: 'empty' | 'ambiguous'
    }>

/** Serializable data only. The transport/Request/credentials never belong here. */
export type RequestScope = Readonly<{
  user: AuthUser
  auth?: AuthInfo
  workspaces: Readonly<WorkspaceMembership[]>
  projects: Readonly<ProjectSummary[]>
  selection: ScopeSelection
}>

export type ScopeOptions = Readonly<{
  requireProject?: boolean
  requireWorkspace?: boolean
  /** Route parameters may explicitly supply these, without client store fallback. */
  projectHint?: string
  workspaceHint?: string
}>

const scopeOptionsFields = {
  requireProject: Schema.optional(Schema.Boolean),
  requireWorkspace: Schema.optional(Schema.Boolean),
  projectHint: Schema.optional(Schema.String),
  workspaceHint: Schema.optional(Schema.String),
}

export const ScopeOptionsSchema = Schema.Struct(scopeOptionsFields)

const requestScopeAuthFields = {
  kind: Schema.Literals(['human', 'agent']),
  method: Schema.Literals(['oauth', 'pk', 'pat', 'access', 'dev', 'public']),
  credentialId: Schema.optional(Schema.String),
  clientId: Schema.optional(Schema.String),
  scopes: Schema.optional(Schema.mutable(Schema.Array(Schema.String))),
}

const projectScopeSelectionFields = {
  kind: Schema.Literal('project'),
  workspace: WorkspaceMembershipSchema,
  project: ProjectSummarySchema,
}

const requiredScopeSelectionFields = {
  kind: Schema.Literal('selection-required'),
  target: Schema.Literals(['workspace', 'project']),
  reason: Schema.Literals(['empty', 'ambiguous']),
}

const requestScopeFields = {
  user: AuthUserSchema,
  workspaces: Schema.Array(WorkspaceMembershipSchema),
  projects: ProjectCatalogSchema,
  auth: Schema.optional(Schema.Struct(requestScopeAuthFields)),
  selection: Schema.Union([
    Schema.Struct({ kind: Schema.Literal('global') }),
    Schema.Struct({ kind: Schema.Literal('workspace'), workspace: WorkspaceMembershipSchema }),
    Schema.Struct(projectScopeSelectionFields),
    Schema.Struct(requiredScopeSelectionFields),
  ]),
}

export const RequestScopeSchema = Schema.Struct(requestScopeFields)

export const queryHint = function queryHint(url: URL, name: string): string | undefined {
  const values = url.searchParams.getAll(name).filter((value) => String.isNonEmpty(value))
  const [first] = values
  if (values.some((value) => value !== first)) {
    throw new ScopeError(HTTP_BAD_REQUEST, `Ambiguous ${name} parameter.`)
  }
  return first
}

export const readProjectHint = function readProjectHint(url: URL): string | undefined {
  const query = queryHint(url, 'projectId') ?? queryHint(url, 'project')
  if (Predicate.isNotNullish(query) && String.isNonEmpty(query)) {
    return query
  }
  // Path parameters come from Effront's matched route through RequestServices.
  // Other ?id values identify issues, wiki pages or feedback, not projects.
  return url.pathname.replace(/\/$/u, '') === '/projects/view' ? queryHint(url, 'id') : undefined
}

export const matchesProject = function matchesProject(project: ProjectSummary, hint: string): boolean {
  return project.id === hint || project.key === hint || project.slug === hint
}

export const selectedWorkspace = function selectedWorkspace(
  workspaces: Readonly<WorkspaceMembership[]>,
  hint: string | undefined,
): WorkspaceMembership | undefined {
  if (Predicate.isNullish(hint) || String.isEmpty(hint)) {
    return undefined
  }
  const matches = workspaces.filter((workspace) => workspace.slug === hint)
  if (!hasSingleItem(matches)) {
    throw new ScopeError(HTTP_FORBIDDEN, 'Selected workspace is not accessible.')
  }
  return matches[0]
}

const selectProject = function selectProject(
  candidates: Readonly<ProjectSummary[]>,
  projectHint: string | undefined,
  session: AuthSession,
): ScopeSelection {
  const matches =
    Predicate.isNotNullish(projectHint) && String.isNonEmpty(projectHint)
      ? candidates.filter((project) => matchesProject(project, projectHint))
      : candidates
  if (Predicate.isNotNullish(projectHint) && String.isNonEmpty(projectHint) && Array.isReadonlyArrayEmpty(matches)) {
    throw new ScopeError(HTTP_NOT_FOUND, 'Selected project is not accessible.')
  }
  if (hasSingleItem(matches)) {
    const [project] = matches
    const membership = session.workspaces.find(
      (item) => item.id === project.workspace_id && item.slug === project.workspace_slug,
    )
    if (!membership) {
      throw new ScopeError(HTTP_FORBIDDEN, 'Selected project is not accessible.')
    }
    return { kind: 'project', workspace: membership, project }
  }
  return {
    kind: 'selection-required',
    target: 'project',
    reason: Array.isReadonlyArrayEmpty(matches) ? 'empty' : 'ambiguous',
  }
}

/**
 * Pure selection policy, independent of browser state and framework lifecycle.
 *
 * @param {AuthSession} session The authenticated user and their workspace memberships.
 * @param {Readonly<ProjectSummary[]>} projects The project catalog to consider for that session.
 * @param {URL} url The request URL used to resolve selectors.
 * @param {ScopeOptions} options Explicit selectors and requirements for the route.
 * @returns {RequestScope} The resolved global, workspace, or project scope, or a requirement to make a selection.
 */
export const resolveScope = function resolveScope(
  session: AuthSession,
  projects: Readonly<ProjectSummary[]>,
  url: URL,
  options: ScopeOptions = {},
): RequestScope {
  const workspaceHint = options.workspaceHint ?? queryHint(url, 'workspace')
  const projectHint = options.projectHint ?? readProjectHint(url)
  const workspace = selectedWorkspace(session.workspaces, workspaceHint)
  const candidates = workspace ? projects.filter((project) => project.workspace_id === workspace.id) : projects
  const selectScope = (): ScopeSelection => {
    if ((Predicate.isNotNullish(projectHint) && String.isNonEmpty(projectHint)) || options.requireProject === true) {
      return selectProject(candidates, projectHint, session)
    }
    if (workspace) {
      return { kind: 'workspace', workspace }
    }
    if (options.requireWorkspace === true) {
      return hasSingleItem(session.workspaces)
        ? { kind: 'workspace', workspace: session.workspaces[0] }
        : {
            kind: 'selection-required',
            target: 'workspace',
            reason: Array.isReadonlyArrayEmpty(session.workspaces) ? 'empty' : 'ambiguous',
          }
    }
    return { kind: 'global' }
  }
  const selection = selectScope()
  return { user: session.user, workspaces: session.workspaces, projects, selection }
}
