import { Effect, Layer, Schema } from 'effect'
import { HttpServer, HttpServerResponse } from 'effect/http'
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from 'effect/http-api'

import {
  ArchiveProjectInputSchema,
  CreateProjectInputSchema,
  UpdateDescriptionInputSchema,
} from '#contracts/web-schemas/projects.ts'
import type { CreateProjectInput } from '#contracts/web-schemas/projects.ts'
import { createProject, updateProject } from '@/features/projects/commands.ts'
import { RequestServices } from '@/request.ts'
import { runBrowserCommand } from '@/server/browser-command.ts'
import { resolveFunctionContext, resolveWorkspaceFunctionContext } from '@/server/function-context.ts'
import { checkSameOriginMutation } from '@/server/mutation.ts'

import { PROJECT_ARCHIVE_PATH, PROJECT_DESCRIPTION_PATH, PROJECT_FORM_PATH, projectHref } from './paths.ts'

const SEE_OTHER = 303
const PRIVATE = { 'cache-control': 'private, no-store' }
const FormPayload = CreateProjectInputSchema.pipe(HttpApiSchema.asFormUrlEncoded())
const Redirect = Schema.Void.pipe(HttpApiSchema.status(SEE_OTHER))
const CreateProject = HttpApiEndpoint.post('createProject', PROJECT_FORM_PATH, {
  payload: FormPayload,
  success: Redirect,
})
const UpdateDescription = HttpApiEndpoint.post('updateDescription', PROJECT_DESCRIPTION_PATH, {
  payload: UpdateDescriptionInputSchema.pipe(HttpApiSchema.asFormUrlEncoded()),
  success: Redirect,
})
const ArchiveProject = HttpApiEndpoint.post('archiveProject', PROJECT_ARCHIVE_PATH, {
  payload: ArchiveProjectInputSchema.pipe(HttpApiSchema.asFormUrlEncoded()),
  success: Redirect,
})
const ProjectApi = HttpApi.make('ProjektorBrowserProjects').add(
  HttpApiGroup.make('projects').add(CreateProject, UpdateDescription, ArchiveProject),
)

const createProjectResponse = Effect.fn('ProjektorBrowser.createProject')(function* (input: CreateProjectInput) {
  const { request } = yield* RequestServices
  yield* checkSameOriginMutation(request)
  const context = yield* resolveWorkspaceFunctionContext(input)
  const project = yield* runBrowserCommand(context, (client) =>
    createProject(client, {
      name: input.name.trim(),
      key: input.key.trim(),
      description: input.description.trim(),
    }),
  )
  const href = projectHref({ id: project.id, slug: project.slug, workspaceSlug: context.workspaceSlug })
  return HttpServerResponse.redirect(href, { status: SEE_OTHER, headers: PRIVATE })
})

const updateProjectResponse = Effect.fn('ProjektorBrowser.updateProject')(function* (
  selectors: Readonly<{ workspaceSlug: string; projectId: string }>,
  input: Readonly<{ description: string }> | Readonly<{ archived: boolean }>,
) {
  const { request } = yield* RequestServices
  yield* checkSameOriginMutation(request)
  const context = yield* resolveFunctionContext(selectors, { requireWorkspace: true, requireProject: true })
  yield* runBrowserCommand(context, (client) => updateProject(client, selectors.projectId, input))
  const href = projectHref({ id: selectors.projectId, workspaceSlug: selectors.workspaceSlug, slug: undefined })
  return HttpServerResponse.redirect(href, { status: SEE_OTHER, headers: PRIVATE })
})

const respond = <R>(
  response: Effect.Effect<HttpServerResponse.HttpServerResponse, Readonly<{ status: number; message: string }>, R>,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, R> =>
  response.pipe(
    Effect.matchEffect({
      onFailure: ({ status, message }) =>
        Effect.succeed(HttpServerResponse.text(message, { status, headers: PRIVATE })),
      onSuccess: Effect.succeed,
    }),
  )

const handlers = HttpApiBuilder.group(ProjectApi, 'projects', (projects) =>
  projects
    .handle('createProject', ({ payload }) => respond(createProjectResponse(payload)))
    .handle('updateDescription', ({ payload }) =>
      respond(updateProjectResponse(payload, { description: payload.description.trim() })),
    )
    .handle('archiveProject', ({ payload }) =>
      respond(updateProjectResponse(payload, { archived: payload.operation === 'archive' })),
    ),
)

export const ProjectCommands = HttpApiBuilder.layer(ProjectApi).pipe(
  // oxlint-disable-next-line rules/no-effect-provide -- Register the project catalog's create, description, and archive forms with their handlers.
  Layer.provide([handlers, HttpServer.layerServices]),
)
