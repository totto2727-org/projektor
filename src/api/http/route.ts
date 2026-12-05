import { Effect, Predicate } from 'effect'
import { HttpRouter, HttpServerResponse } from 'effect/http'
import type { HttpMethod } from 'effect/http'
import { CorePublicError } from 'projektor/core-client'

import { authMiddleware } from '#api/middleware/auth.ts'
import { etagMiddleware } from '#api/middleware/etag.ts'
import { workspaceMiddleware } from '#api/middleware/workspace.ts'
import { isServiceError } from '#contracts/errors.ts'
import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { HTTP_INTERNAL_SERVER_ERROR, HTTP_OK } from '#contracts/http-status.ts'

import { serviceErrToResponse } from './error-adapter.ts'
import { ApiIdentity, ApiRequest, ApiWorkspaceContext } from './request.ts'

const routeInput = Effect.gen(function* () {
  const invocation = yield* ApiRequest
  const params = yield* HttpRouter.params
  return { ...invocation, params, url: new URL(invocation.request.url) }
})

export type RequestInput = Effect.Success<typeof routeInput>
export type IdentityInput = RequestInput & Readonly<{ identity: ApiIdentity['Service'] }>
export type WorkspaceInput = IdentityInput & Readonly<{ workspace: ApiWorkspaceContext['Service'] }>

const identityInput = Effect.gen(function* () {
  return { ...(yield* routeInput), identity: yield* ApiIdentity }
})

const workspaceInput = Effect.gen(function* () {
  return { ...(yield* identityInput), workspace: yield* ApiWorkspaceContext }
})

export type ApiResponse = HttpServerResponse.HttpServerResponse | Response

type Method = HttpMethod.HttpMethod | '*'
type RoutePolicy = Readonly<{ method: Method; conditional?: boolean; allowQueryWorkspaceFallback?: boolean }>
type Handler<Input> = (input: Input) => ApiResponse | Promise<ApiResponse> | Effect.Effect<ApiResponse, unknown>

// Preserve platform-owned bodies and Cloudflare WebSocket upgrades at the Fetch boundary.
export const fromApiResponse = (response: ApiResponse): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.isHttpServerResponse(response)
    ? response
    : HttpServerResponse.raw(response, { status: response.status })

export const jsonResponse = (
  body: unknown,
  status = HTTP_OK,
  headers?: HttpServerResponse.Options['headers'],
): HttpServerResponse.HttpServerResponse => HttpServerResponse.jsonUnsafe(body, { status, headers })

export const requestErrorResponse = (
  error: unknown,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, ApiRequest> =>
  Effect.gen(function* () {
    if (error instanceof CorePublicError || isServiceError(error)) {
      return serviceErrToResponse(error)
    }
    const { request } = yield* ApiRequest
    hostDiagnostics.error('unhandled error', { method: request.method, path: new URL(request.url).pathname, error })
    return jsonResponse({ error: 'Internal Server Error' }, HTTP_INTERNAL_SERVER_ERROR)
  })

const runHandler = <Input, R>(
  input: Effect.Effect<Input, never, R>,
  handle: Handler<Input>,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, R | ApiRequest> =>
  Effect.flatMap(input, (request) => {
    const response = Effect.try({
      try: (): ReturnType<Handler<Input>> => handle(request),
      catch: (error) => error,
    }).pipe(
      Effect.flatMap((result) => {
        if (Effect.isEffect(result)) {
          return result
        }
        if (HttpServerResponse.isHttpServerResponse(result) || result instanceof Response) {
          return Effect.succeed(result)
        }
        return Effect.tryPromise({ try: async () => result, catch: (error) => error })
      }),
      Effect.map(fromApiResponse),
      Effect.catchDefect(Effect.fail),
    )
    return Effect.matchEffect(response, { onFailure: requestErrorResponse, onSuccess: Effect.succeed })
  })

export const publicRoute = (
  method: Method,
  path: HttpRouter.PathInput,
  handle: Handler<RequestInput>,
): HttpRouter.Route<never, ApiRequest> => HttpRouter.route(method, path, runHandler(routeInput, handle))

export const authenticatedRoute = (
  method: Method | RoutePolicy,
  path: HttpRouter.PathInput,
  handle: Handler<IdentityInput>,
): HttpRouter.Route<never, ApiRequest> => {
  const policy = Predicate.isString(method) ? { method } : method
  const handler = runHandler(identityInput, handle)
  const response = policy.conditional === true ? etagMiddleware(handler) : handler
  return HttpRouter.route(policy.method, path, authMiddleware(response))
}

export const workspaceRoute = (
  method: Method | RoutePolicy,
  path: HttpRouter.PathInput,
  handle: Handler<WorkspaceInput>,
): HttpRouter.Route<never, ApiRequest> => {
  const policy = Predicate.isString(method) ? { method } : method
  const handler = runHandler(workspaceInput, handle)
  const response = policy.conditional === true ? etagMiddleware(handler) : handler
  const workspaceResponse = workspaceMiddleware(response, policy)
  return HttpRouter.route(policy.method, path, authMiddleware(workspaceResponse))
}

export const pathParam = ({ params }: RequestInput, name: string): string => params[name] ?? ''

export const firstQueryValues = ({ url }: RequestInput): Readonly<Record<string, string | undefined>> =>
  Object.fromEntries([...url.searchParams].toReversed())
