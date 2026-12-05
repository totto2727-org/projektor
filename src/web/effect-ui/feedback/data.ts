import { Effect } from 'effect'

import { HTTP_FORBIDDEN, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { FeedbackDetailSchema } from '#contracts/web-schemas/feedback.ts'
import type { RequestScope, WorkspaceMembership } from '#core/web/scope.ts'
import { browserRequest, coreResult } from '@/core.ts'
import { RequestServices } from '@/request.ts'
import type { PageFailure } from '@/request.ts'
import { ScopeError } from '@/server/errors.ts'

import type { FeedbackProject } from './contract.ts'

export const canManageFeedback = (workspace: WorkspaceMembership): boolean =>
  workspace.role === 'owner' || workspace.role === 'admin'

export const hasInteractiveSession = ({ auth }: RequestScope): boolean =>
  auth?.kind === 'human' && (auth.method === 'access' || auth.method === 'dev')

export const requireManager = (workspace: WorkspaceMembership): Effect.Effect<void, ScopeError> =>
  canManageFeedback(workspace)
    ? Effect.void
    : Effect.fail(new ScopeError(HTTP_FORBIDDEN, 'A workspace owner or admin can review feedback.'))

type SourcePage = Readonly<{
  data: typeof FeedbackDetailSchema.Type
  project: FeedbackProject
  scope: RequestScope
}>

export const readSource = (sourceId: string, status: string): Effect.Effect<SourcePage, PageFailure, RequestServices> =>
  Effect.gen(function* () {
    const services = yield* RequestServices
    const scope = yield* services.scope()
    const { selection } = scope
    const workspace = selection.kind === 'workspace' || selection.kind === 'project' ? selection.workspace : undefined
    const data = yield* coreResult(
      FeedbackDetailSchema,
      services.core.webFeedbackDetail({
        request: browserRequest(services.request),
        sourceId,
        status,
        workspaceId: workspace?.id,
      }),
    )
    if (selection.kind === 'project' && data.projectId !== selection.project.id) {
      return yield* new ScopeError(HTTP_NOT_FOUND, 'Feedback source not found.')
    }
    const project = { workspaceSlug: data.workspaceSlug, projectId: data.projectId }
    return { data, project, scope }
  })
