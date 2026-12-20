import { Effect, Predicate } from 'effect'

import { isInteractiveBrowserSession } from '#contracts/api-auth.ts'
import { HTTP_FORBIDDEN, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import type { RequestScope } from '#core/web/scope.ts'
import { browserRequest } from '@/core.ts'
import { RequestServices } from '@/request.ts'
import type { PageFailure } from '@/request.ts'
import {
  checkedPageRead,
  requireAuthenticatedDataSession,
  requireDataProject,
  requireDataWorkspace,
} from '@/server/data-context.ts'
import { ScopeError } from '@/server/errors.ts'
import { resolveFunctionContext } from '@/server/function-context.ts'
import type { FunctionContext } from '@/server/function-context.ts'

import { planningHref } from './contract.ts'
import type { PlanningScope } from './contract.ts'

type ProjectSelection = Extract<RequestScope['selection'], { kind: 'project' }>

export const projectTarget = ({ project, workspace }: ProjectSelection): PlanningScope => ({
  projectId: project.id,
  workspaceSlug: workspace.slug,
})

export const planningRead = Effect.gen(function* () {
  const services = yield* RequestServices
  const scope = yield* services.scope({ requireProject: true })
  yield* checkedPageRead(() => {
    requireAuthenticatedDataSession(scope)
  })
  const input = { core: services.core, request: browserRequest(services.request) }
  const { selection } = scope
  if (selection.kind !== 'project') {
    return { kind: 'picker', projects: scope.projects, url: services.url } as const
  }
  const { project, workspace } = selection
  yield* checkedPageRead(() => {
    requireDataWorkspace(scope, workspace.id)
    requireDataProject(scope, project.id, workspace.id)
  })
  const canWrite = isInteractiveBrowserSession(scope.auth) && Predicate.isNullish(project.archived_at)
  return { kind: 'project', input, selection, url: services.url, canWrite } as const
})

interface WriteScope {
  context: FunctionContext
  selection: ProjectSelection
  target: PlanningScope
}

export const planningWrite = (input: PlanningScope): Effect.Effect<WriteScope, PageFailure, RequestServices> =>
  Effect.gen(function* () {
    const context = yield* resolveFunctionContext(input, { requireProject: true, requireWorkspace: true })
    const { selection } = context.scope
    if (selection.kind !== 'project') {
      return yield* new ScopeError(HTTP_NOT_FOUND, 'Select an accessible project.')
    }
    if (!isInteractiveBrowserSession(context.scope.auth)) {
      return yield* new ScopeError(HTTP_FORBIDDEN, 'An interactive browser session is required.')
    }
    if (Predicate.isNotNullish(selection.project.archived_at)) {
      return yield* new ScopeError(HTTP_FORBIDDEN, 'Archived projects cannot be changed.')
    }
    return { context, selection, target: projectTarget(selection) }
  })

interface ProjectChoice {
  id: string
  name: string
  workspace: string
  href: string
}

export const planningProjects = (projects: RequestScope['projects'], path: string, url: URL): ProjectChoice[] => {
  const workspace = url.searchParams.get('workspace')
  return projects
    .filter((project) => Predicate.isNullish(workspace) || project.workspace_slug === workspace)
    .map((project) => ({
      id: project.id,
      name: project.name,
      workspace: project.workspace_name,
      href: planningHref(path, { projectId: project.id, workspaceSlug: project.workspace_slug }),
    }))
}
