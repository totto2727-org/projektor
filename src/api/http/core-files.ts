import { Effect, Predicate } from 'effect'

import { CORE_ACTOR_HEADER } from '#core/contract.ts'

import type { WorkspaceInput } from './route.ts'

/**
 * Send a streaming file request through the native Core binding.
 *
 * @param {WorkspaceInput} input The API request with its verified actor and selected workspace.
 * @param {string} pathname Internal Core file route.
 * @param {Request} [upload] Original upload request supplying its stream and Content-Type.
 * @returns {Effect.Effect<Response, unknown>} An effect yielding the unbuffered response from Core.
 */
export const coreFileRequest = (
  { request, env, identity, workspace }: WorkspaceInput,
  pathname: string,
  upload?: Request,
): Effect.Effect<Response, unknown> => {
  const url = new URL(pathname, 'https://core.internal')
  url.searchParams.set('workspaceId', workspace.id)
  const headers = new Headers({ [CORE_ACTOR_HEADER]: JSON.stringify(identity.actor) })
  const contentType = upload?.headers.get('Content-Type')
  if (Predicate.isNotNullish(contentType)) {
    headers.set('Content-Type', contentType)
  }
  return Effect.tryPromise({
    try: async () =>
      env.CORE.fetch(new Request(url, { method: request.method, headers, body: upload?.body, signal: request.signal })),
    catch: (error) => error,
  })
}
