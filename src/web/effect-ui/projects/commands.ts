import { Effect, Layer, Schema } from 'effect'
import { HttpServer, HttpServerResponse } from 'effect/http'
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from 'effect/http-api'

import { CreateProjectInputSchema } from '#contracts/web-schemas/projects.ts'
import type { CreateProjectInput } from '#contracts/web-schemas/projects.ts'
import { createProject } from '@/features/projects/commands.ts'
import { RequestServices } from '@/request.ts'
import { runBrowserCommand } from '@/server/browser-command.ts'
import { resolveWorkspaceFunctionContext } from '@/server/function-context.ts'
import { checkSameOriginMutation } from '@/server/mutation.ts'

import { PROJECT_FORM_PATH, projectHref } from './paths.ts'

const SEE_OTHER = 303
const PRIVATE = { 'cache-control': 'private, no-store' }
const FormPayload = CreateProjectInputSchema.pipe(HttpApiSchema.asFormUrlEncoded())
const Redirect = Schema.Void.pipe(HttpApiSchema.status(SEE_OTHER))
const CreateProject = HttpApiEndpoint.post('createProject', PROJECT_FORM_PATH, {
  payload: FormPayload,
  success: Redirect,
})
const ProjectApi = HttpApi.make('ProjektorBrowserProjects').add(HttpApiGroup.make('projects').add(CreateProject))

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

const handlers = HttpApiBuilder.group(ProjectApi, 'projects', (projects) =>
  projects.handle('createProject', ({ payload }) =>
    createProjectResponse(payload).pipe(
      Effect.matchEffect({
        onFailure: ({ status, message }) =>
          Effect.succeed(HttpServerResponse.text(message, { status, headers: PRIVATE })),
        onSuccess: Effect.succeed,
      }),
    ),
  ),
)

export const ProjectCommands = HttpApiBuilder.layer(ProjectApi).pipe(
  Layer.provide([handlers, HttpServer.layerServices]),
)
