import { Effect, Layer, Schema } from 'effect'
import type { Digest } from 'effect/crypto'
import { HttpServer, HttpServerResponse } from 'effect/http'
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from 'effect/http-api'
import { decodeCoreReply, makeCoreClient } from 'projektor/core-client'

import { ApiIdentity, ApiRequest } from '#api/http/request.ts'
import { requestErrorResponse } from '#api/http/route.ts'
import { authMiddleware } from '#api/middleware/auth.ts'
import { etagMiddleware } from '#api/middleware/etag.ts'
import { ApiResults } from '#contracts/api-results.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'

const WorkspaceInput = Schema.Struct({ name: Schema.String, slug: Schema.String })
const WorkspaceCreated = ApiResults.apiCreateWorkspace.pipe(HttpApiSchema.status('Created'))
const ProjectQuery = Schema.Struct({ includeArchived: Schema.optionalKey(Schema.String) })

export const CollectionsApi = HttpApi.make('ProjektorCollections').add(
  HttpApiGroup.make('collections').add(
    HttpApiEndpoint.get('workspaces', '/api/workspaces', { success: ApiResults.apiListWorkspaces }),
    HttpApiEndpoint.post('createWorkspace', '/api/workspaces', {
      payload: WorkspaceInput,
      success: WorkspaceCreated,
    }),
    HttpApiEndpoint.get('projects', '/api/projects', { query: ProjectQuery, success: ApiResults.apiListProjects }),
  ),
)

const authorizedCore = Effect.gen(function* () {
  const { env } = yield* ApiRequest
  const { actor } = yield* ApiIdentity
  return { core: makeCoreClient(env.CORE), actor }
})

const workspacesResponse = HttpServerResponse.schemaJson(ApiResults.apiListWorkspaces)
const workspaceCreatedResponse = HttpServerResponse.schemaJson(WorkspaceCreated)
const projectsResponse = HttpServerResponse.schemaJson(ApiResults.apiListProjects)

const respond = <E, R>(
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  conditional = false,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  ApiRequest | Digest.Digest | Exclude<R, ApiIdentity>
> => {
  const response = Effect.matchEffect(handler, { onFailure: requestErrorResponse, onSuccess: Effect.succeed })
  return authMiddleware(conditional ? etagMiddleware(response) : response)
}

const CollectionsHandlers = HttpApiBuilder.group(CollectionsApi, 'collections', (handlers) =>
  handlers
    .handle('workspaces', () =>
      respond(
        Effect.gen(function* () {
          const { core, actor } = yield* authorizedCore
          const list = yield* decodeCoreReply(ApiResults.apiListWorkspaces, core.apiListWorkspaces(actor))
          return yield* workspacesResponse(list)
        }),
      ),
    )
    .handle('createWorkspace', ({ payload }) =>
      respond(
        Effect.gen(function* () {
          const { core, actor } = yield* authorizedCore
          const workspace = yield* decodeCoreReply(
            ApiResults.apiCreateWorkspace,
            core.apiCreateWorkspace(actor, payload),
          )
          return yield* workspaceCreatedResponse(workspace, { status: HTTP_CREATED })
        }),
      ),
    )
    .handle('projects', ({ query }) =>
      respond(
        Effect.gen(function* () {
          const { core, actor } = yield* authorizedCore
          const projects = yield* decodeCoreReply(
            ApiResults.apiListProjects,
            core.apiListProjects(actor, query.includeArchived === 'true'),
          )
          return yield* projectsResponse(projects)
        }),
        true,
      ),
    ),
)

export const CollectionRoutes = HttpApiBuilder.layer(CollectionsApi).pipe(
  // oxlint-disable-next-line rules/no-effect-provide -- Register the authenticated workspace and project collections with their HTTP services.
  Layer.provide([CollectionsHandlers, HttpServer.layerServices]),
)
