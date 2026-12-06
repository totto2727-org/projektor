import { Effect, Predicate, Schema } from 'effect'
import { HttpIncomingMessage, HttpRouter, HttpServerError, HttpServerRequest, HttpServerResponse } from 'effect/http'
import type { HttpMethod } from 'effect/http'
import { CorePublicError } from 'projektor/core-client'

import { authMiddleware } from '#api/middleware/auth.ts'
import { etagMiddleware } from '#api/middleware/etag.ts'
import { workspaceMiddleware } from '#api/middleware/workspace.ts'
import { PayloadTooLargeError, ValidationError, isServiceError, validationIssues } from '#contracts/errors.ts'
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
type HandlerResult<R> = ApiResponse | Promise<ApiResponse> | Effect.Effect<ApiResponse, unknown, R>
type Handler<Input, R> = (input: Input) => HandlerResult<R>
type PayloadHandler<Input, A, R, D> = Readonly<{
  payload: Effect.Effect<A, unknown, D>
  handle: (input: Input, payload: A) => HandlerResult<R>
}>

// Only endpoints where the operation itself has meaning without an input document opt in.
const EMPTY_BODY_BYTES = 0
const jsonObject = HttpIncomingMessage.schemaBodyJson(Schema.JsonObject)
export const optionalJsonObject = Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
  Effect.flatMap(request.arrayBuffer, ({ byteLength }) =>
    byteLength === EMPTY_BODY_BYTES ? Effect.undefined : jsonObject(request),
  ),
)

export const payloadError = (error: unknown): unknown => {
  if (HttpServerError.isHttpServerError(error) && error.reason instanceof HttpServerError.RequestParseError) {
    return error.reason.reason === 'BodyTooLarge'
      ? new PayloadTooLargeError('Request body is too large')
      : new ValidationError(validationIssues(['Request body must be valid JSON']))
  }
  if (Schema.isSchemaError(error)) {
    return new ValidationError(validationIssues(['Request body does not match the expected JSON shape']))
  }
  return error
}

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

const runHandler = <Input, R, HandlerR, A = never, D = never>(
  input: Effect.Effect<Input, never, R>,
  handler: Handler<Input, HandlerR> | PayloadHandler<Input, A, HandlerR, D>,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, R | HandlerR | D | ApiRequest> => {
  const response = Effect.gen(function* () {
    const request = yield* input
    const result = yield* Predicate.isFunction(handler)
      ? Effect.sync((): HandlerResult<HandlerR> => handler(request))
      : Effect.map(Effect.mapError(handler.payload, payloadError), (payload): HandlerResult<HandlerR> =>
          handler.handle(request, payload),
        )
    if (Effect.isEffect(result)) {
      return yield* result
    }
    if (HttpServerResponse.isHttpServerResponse(result) || result instanceof Response) {
      return result
    }
    return yield* Effect.tryPromise({ try: async () => result, catch: (error) => error })
  }).pipe(Effect.map(fromApiResponse), Effect.catchDefect(Effect.fail))
  return Effect.matchEffect(response, { onFailure: requestErrorResponse, onSuccess: Effect.succeed })
}

export const publicRoute = <R = never>(
  method: Method,
  path: HttpRouter.PathInput,
  handle: Handler<RequestInput, R>,
): HttpRouter.Route<never, ApiRequest | Exclude<R, HttpRouter.Provided>> =>
  HttpRouter.route(method, path, runHandler(routeInput, handle))

export const authenticatedRoute = <R = never>(
  method: Method | RoutePolicy,
  path: HttpRouter.PathInput,
  handle: Handler<IdentityInput, R>,
): HttpRouter.Route<never, ApiRequest | Exclude<Exclude<R, ApiIdentity>, HttpRouter.Provided>> => {
  const policy = Predicate.isString(method) ? { method } : method
  const handler = runHandler(identityInput, handle)
  const response = policy.conditional === true ? etagMiddleware(handler) : handler
  return HttpRouter.route(policy.method, path, authMiddleware(response))
}

export const workspaceRoute = <R = never, A = never, D = never>(
  method: Method | RoutePolicy,
  path: HttpRouter.PathInput,
  handle: Handler<WorkspaceInput, R> | PayloadHandler<WorkspaceInput, A, R, D>,
): HttpRouter.Route<
  never,
  ApiRequest | Exclude<Exclude<Exclude<R | D, ApiWorkspaceContext>, ApiIdentity>, HttpRouter.Provided>
> => {
  const policy = Predicate.isString(method) ? { method } : method
  const handler = runHandler(workspaceInput, handle)
  const response = policy.conditional === true ? etagMiddleware(handler) : handler
  const workspaceResponse = workspaceMiddleware(response, policy)
  return HttpRouter.route(policy.method, path, authMiddleware(workspaceResponse))
}

export const pathParam = ({ params }: RequestInput, name: string): string => params[name] ?? ''

export const firstQueryValues = ({ url }: RequestInput): Readonly<Record<string, string | undefined>> =>
  Object.fromEntries([...url.searchParams].toReversed())
