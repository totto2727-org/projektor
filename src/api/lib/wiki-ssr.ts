import { Effect, Option, Predicate, String } from 'effect'

import { ApiRequest } from '#api/http/request.ts'
import { authenticateRequest } from '#api/middleware/auth.ts'
import { resolveWorkspace, subdomainRoutingEnabled } from '#api/middleware/workspace.ts'
import { serviceContext } from '#api/services/types.ts'
import { getWikiPage } from '#api/services/wiki.ts'
import { tokenAllows } from '#contracts/auth-scopes.ts'

/*
 * PROJ-487 fix-up: server-side redirect + metadata injection for the /wiki catch-all
 * need a workspace-scoped ServiceCtx, but a plain top-level browser navigation carries
 * none of the signals normal API workspace routing requires. Resolve the same selectors
 * with DEFAULT_WORKSPACE_SLUG as a last resort. Failure must serve only the plain shell.
 */
const wikiWorkspaceSlug = ({ request, env }: ApiRequest['Service']): string | undefined => {
  const subdomainSlug = subdomainRoutingEnabled(env.WORKSPACE_SUBDOMAIN_ROUTING)
    ? request.headers.get('host')?.split('.')[0]
    : undefined
  return request.headers.get('X-Workspace-Slug') ?? subdomainSlug ?? env.DEFAULT_WORKSPACE_SLUG
}

export interface WikiSsrPage {
  title: string
  content: string
  url: string
}

/*
 * Best-effort: authenticates the request and resolves a workspace-scoped wiki page for
 * SSR purposes (redirect target / injected metadata). Returns undefined on failure to
 * authenticate, resolve a workspace, or find/view the page — callers must fall back to
 * serving the plain static shell rather than erroring the page load, and must never let
 * this leak page existence/content to an unauthenticated caller.
 */
export const resolveWikiPageForSsr = (slugOrId: string): Effect.Effect<WikiSsrPage | undefined, never, ApiRequest> =>
  Effect.gen(function* () {
    const invocation = yield* ApiRequest
    const slug = wikiWorkspaceSlug(invocation)
    if (Predicate.isNullish(slug) || String.isEmpty(slug)) {
      return Option.none<WikiSsrPage>()
    }
    const identity = yield* authenticateRequest
    const { tokenScopes } = identity.principal
    if (Predicate.isNotNullish(tokenScopes) && !tokenAllows(tokenScopes, 'read')) {
      return Option.none<WikiSsrPage>()
    }
    const workspace = yield* resolveWorkspace(invocation.env, identity.actor, { kind: 'slug', value: slug })
    const { title, content, url } = yield* Effect.tryPromise(async () =>
      getWikiPage(serviceContext({ env: invocation.env, identity, workspace }), slugOrId),
    )
    return Option.some({ title, content, url })
  }).pipe(Effect.orElseSucceed(Option.none<WikiSsrPage>), Effect.map(Option.getOrUndefined))

const EXCERPT_ELLIPSIS = '…'

const plainTextExcerpt = function plainTextExcerpt(markdown: string, maxLen = 200): string {
  const plain = markdown
    .replaceAll(/```[\s\S]*?```/gu, ' ')
    .replaceAll(/!\[[^\]]*\]\([^)]*\)/gu, ' ')
    .replaceAll(/\[(?<label>[^\]]*)\]\([^)]*\)/gu, '$<label>')
    .replaceAll(/\[\[(?<label>[^\]|]*)(?:\|[^\]]*)?\]\]/gu, '$<label>')
    .replaceAll(/[#>*_`~-]/gu, ' ')
    .replaceAll(/\s+/gu, ' ')
    .trim()
  return plain.length > maxLen
    ? `${String.takeLeft(plain, maxLen - EXCERPT_ELLIPSIS.length)}${EXCERPT_ELLIPSIS}`
    : plain
}

/*
 * Rewrites <title> and og:title/og:description/og:url on the static wiki shell response
 * with real values for a resolved page. Never throws — a rewrite failure just means the
 * caller serves the unmodified shell.
 */
export const injectWikiMetadata = function injectWikiMetadata(
  response: Response,
  page: WikiSsrPage,
  pageUrl: string,
): Response {
  const { title } = page
  const description = plainTextExcerpt(page.content)
  return new HTMLRewriter()
    .on('title', {
      element: (el) => {
        el.setInnerContent(`${title} — Projektor Wiki`)
      },
    })
    .on('meta[property="og:title"]', {
      element: (el) => {
        el.setAttribute('content', title)
      },
    })
    .on('meta[property="og:description"]', {
      element: (el) => {
        el.setAttribute('content', description)
      },
    })
    .on('meta[property="og:url"]', {
      element: (el) => {
        el.setAttribute('content', pageUrl)
      },
    })
    .transform(response)
}
