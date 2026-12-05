import { Predicate } from 'effect'
import type { Context } from 'hono'

import { CORE_ACTOR_HEADER } from '#core/contract.ts'
import type { HonoEnv } from '#types'

/**
 * Send a streaming file request through the native Core binding.
 *
 * @param {Context<HonoEnv>} httpContext API request context with the method, workspace and authentication proof.
 * @param {string} pathname Internal Core file route.
 * @param {Request} [upload] Original upload request supplying the stream and its Content-Type.
 * @returns {Promise<Response>} The response from Core.
 */
export const coreFileRequest = async function coreFileRequest(
  httpContext: Context<HonoEnv>,
  pathname: string,
  upload?: Request,
): Promise<Response> {
  const workspace = httpContext.get('workspace')
  const url = new URL(pathname, 'https://core.internal')
  url.searchParams.set('workspaceId', workspace.id)
  const headers = new Headers({ [CORE_ACTOR_HEADER]: JSON.stringify(httpContext.get('coreActor')) })
  const contentType = upload?.headers.get('Content-Type')
  if (Predicate.isNotNullish(contentType)) {
    headers.set('Content-Type', contentType)
  }
  return httpContext.env.CORE.fetch(new Request(url, { method: httpContext.req.method, headers, body: upload?.body }))
}
