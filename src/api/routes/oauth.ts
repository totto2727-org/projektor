import type { AuthRequest, OAuthHelpers } from '@cloudflare/workers-oauth-provider'
import { AuthorizationError } from '@cloudflare/workers-oauth-provider'
import { Data, Effect, Option, Predicate, Result, Schema } from 'effect'
import { HttpIncomingMessage, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { decodeCoreReply, makeCoreClient } from 'projektor/core-client'
import type { CorePublicError } from 'projektor/core-client'

import { authenticatedRoute } from '#api/http/route.ts'
import type { IdentityInput } from '#api/http/route.ts'
import type { AuthUser } from '#api/middleware/auth.ts'
import { isPublicViewer } from '#api/middleware/auth.ts'
import { signConsentToken, verifyConsentToken } from '#api/oauth/consent-token.ts'
import { ApiConsentWorkspace } from '#contracts/api-public.ts'
import {
  HTTP_BAD_REQUEST,
  HTTP_FORBIDDEN,
  HTTP_INTERNAL_SERVER_ERROR,
  HTTP_OK,
  HTTP_FOUND,
} from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import type { ConsentWorkspace } from '#contracts/oauth-consent.ts'
import {
  describeScope,
  isLoopbackOnlyClient,
  OAuthRequestError,
  parseConsentRequest,
  relyingPartyHost,
} from '#contracts/oauth-consent.ts'
import { currentEpochSeconds } from '#contracts/time.ts'

/*
 * PROJ-656: the consent screen.
 *
 * This is the one part of the OAuth flow the library deliberately does not own. It
 * hands us a parsed authorization request and takes back a decision; everything
 * between — who is asking, which workspace, and whether this human agrees — is
 * projektor's, because only projektor knows what a workspace is.
 *
 * Server-rendered from the Worker rather than built as a page in apps/web (which the
 * ticket originally proposed). The consent screen has to be correct on a deployment
 * with no static assets at all — `wrangler dev` has no ASSETS binding — and it has to
 * read the authorization request, resolve the workspace and mint a signed token in the
 * same request that renders. Shipping it as an SPA island would mean a second
 * round-trip through a JSON endpoint that has to reproduce all of the checks below,
 * and an unstyled flash on the most security-sensitive page in the product.
 */

class OAuthHelpersUnavailable extends Data.TaggedError('OAuthHelpersUnavailable')<{ message: string }> {}

const helpers = function helpers(httpContext: IdentityInput): OAuthHelpers {
  const provider = httpContext.env.OAUTH_PROVIDER
  if (Predicate.isNullish(provider)) {
    throw new OAuthHelpersUnavailable({ message: 'OAuth provider helpers are unavailable' })
  }
  return provider
}

/*
 * PROJ-660, seen on a real deployment: Cloudflare's Email Address Obfuscation is a
 * zone setting, on by default, and it rewrites any address it finds in an HTML response
 * into a placeholder plus a `/cdn-cgi/` script that decodes it. This page's CSP is
 * `default-src 'none'` with no script-src, so that script never runs and the one line
 * telling the user *which account* they are about to hand out reads "[email protected]".
 *
 * `<!--email_off-->` is Cloudflare's documented opt-out and is an ordinary HTML comment
 * everywhere else, so it costs nothing on a deployment that never sees the rewriter.
 */
const emailOff = function emailOff(escaped: string): string {
  return `<!--email_off-->${escaped}<!--/email_off-->`
}

const escapeHtml = function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

const PAGE_STYLE = `
:root { color-scheme: light dark; --bg:#f6f7f9; --card:#fff; --fg:#16181d; --muted:#5b6472; --line:#e3e6ea; --accent:#2f6feb; }
@media (prefers-color-scheme: dark) {
  :root { --bg:#0f1116; --card:#171a21; --fg:#e8eaed; --muted:#9aa3b2; --line:#282d38; --accent:#4c8dff; }
}
* { box-sizing: border-box; }
body { margin:0; padding:1.5rem 1rem; background:var(--bg); color:var(--fg);
  font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;
  display:flex; justify-content:center; align-items:flex-start; min-height:100vh; }
main { background:var(--card); border:1px solid var(--line); border-radius:12px;
  padding:1.75rem; width:100%; max-width:34rem; }
h1 { font-size:1.35rem; margin:0 0 .5rem; }
p { margin:0 0 1rem; color:var(--muted); }
strong { color:var(--fg); }
ul { margin:0 0 1.25rem; padding-left:1.25rem; }
li { margin-bottom:.35rem; }
.meta { font-size:.85rem; border-top:1px solid var(--line); padding-top:1rem; overflow-wrap:anywhere; }
.warn { background:rgba(240,170,20,.12); border:1px solid rgba(240,170,20,.4);
  border-radius:8px; padding:.75rem 1rem; margin-bottom:1.25rem; font-size:.9rem; color:var(--fg); }
.actions { display:flex; flex-wrap:wrap; gap:.75rem; }
button { flex:1 1 10rem; min-height:44px; font:inherit; font-weight:600; border-radius:8px;
  border:1px solid var(--line); padding:.65rem 1rem; cursor:pointer; background:transparent; color:var(--fg); }
button[value="approve"] { background:var(--accent); border-color:var(--accent); color:#fff; }
`

const page = function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${escapeHtml(title)}</title><style>${PAGE_STYLE}</style></head>
<body><main>${body}</main></body></html>`
}

/*
 * A consent screen is the canonical clickjacking target: frame it invisibly over
 * something the user wants to click and the "Allow access" button gets pressed for
 * them. `frame-ancestors 'none'` is the control that stops it, with X-Frame-Options
 * alongside for anything that predates CSP level 2. `form-action 'self'` keeps the
 * decision POST from being retargeted, and `default-src 'none'` means the page cannot
 * pull in anything at all — it needs nothing beyond its own inline stylesheet.
 * `form-action` is enforced on the redirect the POST lands on, not only on the URL
 * the form names. Approving sends the browser to the client's redirect_uri — another
 * origin — so 'self' alone blocks the submission outright, and the browser reports it
 * against /oauth/authorize, which is genuinely same-origin and looks like a false
 * positive. The client's redirect origin therefore has to be named here.
 *
 * It is the origin only, and only the one this request already validated: the library
 * checked redirect_uri against the client's registered URIs before this page rendered,
 * so nothing widens the policy that was not already the approved destination.
 */
const consentCsp = function consentCsp(redirectUri?: string): string {
  const redirect = isNonEmptyText(redirectUri) ? URL.parse(redirectUri) : undefined
  const formAction = redirect ? `'self' ${redirect.origin}` : "'self'"
  return `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; frame-ancestors 'none'; base-uri 'none'`
}

const CONSENT_HEADERS = {
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  // The URL carries the authorization request; nothing about it should be cached.
  'Cache-Control': 'no-store',
} as const

const consentHeaders = function consentHeaders(redirectUri?: string): Record<string, string> {
  return { ...CONSENT_HEADERS, 'Content-Security-Policy': consentCsp(redirectUri) }
}

/**
 * The key the consent token is signed with.
 *
 * Fails closed when JWT_SECRET is unset. Falling back to a default — or letting
 * `undefined` stringify into the key material, which is what happens if this is not
 * checked — would make the signing key identical on every deployment that skipped the
 * secret, and a forgeable consent token is a working CSRF against the one screen in
 * projektor that grants standing access.
 */
const NO_SIGNING_KEY =
  'This projektor instance has no JWT_SECRET configured, so it cannot safely process ' +
  'a consent request. Set it with `wrangler secret put JWT_SECRET` and try again.'

const NO_CONSENTER =
  'You are not signed in as a person who can authorize this. Sign in to projektor first; ' +
  'anonymous read-only visitors and API tokens cannot connect an application.'

const ERROR_PAGES = {
  invalidAuthorizationRequest: {
    status: HTTP_BAD_REQUEST,
    heading: 'Invalid authorization request',
    detail: undefined,
  },
  signInRequired: { status: HTTP_FORBIDDEN, heading: 'Sign-in required', detail: NO_CONSENTER },
  notConfigured: { status: HTTP_INTERNAL_SERVER_ERROR, heading: 'Not configured', detail: NO_SIGNING_KEY },
  unknownApplication: {
    status: HTTP_BAD_REQUEST,
    heading: 'Unknown application',
    detail: 'This application is not registered with projektor.',
  },
  workspaceUnavailable: {
    status: HTTP_FORBIDDEN,
    heading: 'Workspace unavailable',
    detail: 'That workspace does not exist, or you are not a member of it.',
  },
  expiredRequest: {
    status: HTTP_BAD_REQUEST,
    heading: 'This request has expired',
    detail: 'Start the connection again from the application.',
  },
} as const

const errorPage = function errorPage(
  kind: keyof typeof ERROR_PAGES,
  detail: string = ERROR_PAGES[kind].detail ?? '',
): HttpServerResponse.HttpServerResponse {
  const { heading, status } = ERROR_PAGES[kind]
  return HttpServerResponse.text(page(heading, `<h1>${escapeHtml(heading)}</h1><p>${escapeHtml(detail)}</p>`), {
    status,
    contentType: 'text/html; charset=utf-8',
    headers: consentHeaders(),
  })
}

/**
 * Report an authorization failure the way OAuth expects.
 *
 * The library's contract is explicit: an AuthorizationError with no `redirectUri` has
 * not yet had the redirect target validated against the client's registered set, and a
 * caller MUST render locally rather than redirect — bouncing the browser to an
 * unvalidated URI would make this endpoint an open redirect. Once it is populated, the
 * URI has been checked, and redirecting is not merely safe but required: a client left
 * waiting on a callback that never arrives shows the user a hung tab, not an error.
 *
 * @param {AuthorizationError} err Provider failure with any validated redirect URI and OAuth parameters.
 * @returns {Response} A redirect to the validated callback or a local bad-request page.
 */
const authorizationFailure = function authorizationFailure(
  err: AuthorizationError,
): HttpServerResponse.HttpServerResponse {
  if (!isNonEmptyText(err.redirectUri)) {
    return errorPage('invalidAuthorizationRequest', err.description)
  }
  const url = new URL(err.redirectUri)
  url.searchParams.set('error', err.code)
  url.searchParams.set('error_description', err.description)
  if (isNonEmptyText(err.state)) {
    url.searchParams.set('state', err.state)
  }
  /*
   * RFC 9207: error responses carry `iss` too, so a client with several
   * authorization servers configured can tell which one rejected it.
   */
  if (isNonEmptyText(err.issuer)) {
    url.searchParams.set('iss', err.issuer)
  }
  return HttpServerResponse.redirect(url, { status: HTTP_FOUND })
}

/**
 * The human who may consent, or undefined.
 *
 * Fails closed on the two identities that are not a human agreeing to anything:
 * an API token (`authKind === "agent"`) — letting a `pk_` token mint an OAuth grant
 * would upgrade a scoped credential into a long-lived one on the user's behalf — and
 * the shared PUBLIC_READ_ONLY viewer, which is not a person and is the same "user" for
 * every anonymous visitor on the internet. A deployment running with PUBLIC_READ_ONLY
 * and no Cloudflare Access has nobody who can authorize a connector, and must say so
 * rather than silently issuing a grant as the public viewer.
 *
 * @param {IdentityInput} httpContext Request context containing the authenticated identity.
 * @returns {AuthUser | undefined} The Access or development user who can consent, or undefined for other identities.
 */
const consentingUser = function consentingUser(httpContext: IdentityInput): AuthUser | undefined {
  const { auth, user } = httpContext.identity.principal
  if (auth.kind === 'human' && (auth.method === 'access' || auth.method === 'dev') && !isPublicViewer(user)) {
    return user
  }
  return undefined
}

const consentWorkspace = (
  httpContext: IdentityInput,
  workspaceId: string,
): Effect.Effect<Option.Option<ConsentWorkspace>, CorePublicError> =>
  decodeCoreReply(
    ApiConsentWorkspace,
    makeCoreClient(httpContext.env.CORE).apiConsentWorkspace(httpContext.identity.actor, workspaceId),
  )

const consentAuthorizationError = (failure: OAuthRequestError, request: AuthRequest): AuthorizationError =>
  new AuthorizationError(failure.code, {
    description: failure.reason,
    redirectUri: request.redirectUri,
    state: request.state,
    issuer: request.issuer,
  })

const readAuthorizationRequest = (
  httpContext: IdentityInput,
): Effect.Effect<AuthRequest | HttpServerResponse.HttpServerResponse> =>
  /* The parseAuthRequest function is also the client and redirect-URI validator: it resolves the
   * client (fetching and checking the CIMD document for a URL client_id) and rejects
   * a redirect_uri the client has not registered. Everything after this point can
   * therefore trust authRequest.redirectUri. */
  Effect.tryPromise({
    try: async () => helpers(httpContext).parseAuthRequest(httpContext.request),
    catch: (error) => error,
  }).pipe(
    Effect.match({
      onSuccess: (authRequest) => authRequest,
      onFailure: (error) =>
        error instanceof AuthorizationError
          ? authorizationFailure(error)
          : errorPage('unknownApplication', `The application could not be verified: ${globalThis.String(error)}`),
    }),
  )

const readConsentRequest = function readConsentRequest(
  authRequest: AuthRequest,
): ReturnType<typeof parseConsentRequest> | HttpServerResponse.HttpServerResponse {
  const parsed = Result.try(() => parseConsentRequest(authRequest))
  if (Result.isFailure(parsed)) {
    const error = parsed.failure
    if (!(error instanceof OAuthRequestError)) {
      throw error
    }
    return authorizationFailure(consentAuthorizationError(error, authRequest))
  }
  return parsed.success
}

const renderConsent = function renderConsent({
  user,
  token,
  authRequest,
  consent,
  client,
  workspace,
}: {
  user: AuthUser
  token: string
  authRequest: AuthRequest
  consent: ReturnType<typeof parseConsentRequest>
  client: NonNullable<Awaited<ReturnType<OAuthHelpers['lookupClient']>>>
  workspace: ConsentWorkspace
}): HttpServerResponse.HttpServerResponse {
  const host = relyingPartyHost(authRequest.clientId)
  const name = client.clientName ?? host
  /*
   * TODO: Orca lacks CIMD, so DCR is temporary. Restore the pre-fix code once Orca supports CIMD.
   * lookupClient returns ClientInfo without a registration method in workers-oauth-provider v0.10.4.
   * CIMD uses validated HTTPS document URLs, while DCR issues opaque IDs here.
   * The prefix only selects the consent label after parseAuthRequest validates the request.
   */
  const identity = authRequest.clientId.startsWith('https://') ? 'Verified identity' : 'Registered client ID'
  const scopeItems = consent.scopes.map((scope) => `<li>${escapeHtml(describeScope(scope))}</li>`).join('')
  const loopbackWarning = isLoopbackOnlyClient(client.redirectUris)
    ? `<div class="warn">This application receives its response on your own machine
       (<code>${escapeHtml(client.redirectUris[0])}</code>). projektor cannot verify which
       local program that is — only continue if you started this yourself.</div>`
    : ''

  const html = page(
    'Connect an application',
    `<h1>Connect ${escapeHtml(name)}?</h1>
       <p><strong>${escapeHtml(name)}</strong> is asking to access the
       <strong>${escapeHtml(workspace.name)}</strong> workspace as
       <strong>${emailOff(escapeHtml(user.email))}</strong>.</p>
       ${loopbackWarning}
       <p>It will be able to:</p>
       <ul>${scopeItems}</ul>
       <p>Your own permissions still apply — you are a <strong>${escapeHtml(workspace.role)}</strong>
       here, and this application can never do more than you can.</p>
       <form method="post" action="/oauth/authorize">
         <input type="hidden" name="consent_token" value="${escapeHtml(token)}">
         <div class="actions">
           <button type="submit" name="decision" value="deny">Cancel</button>
           <button type="submit" name="decision" value="approve">Allow access</button>
         </div>
       </form>
       <p class="meta">${
         /* Orca still needs DCR. Restore the pre-fix code once Orca supports CIMD. */
         identity
       }: <strong>${escapeHtml(host)}</strong>. The application's name is self-declared.</p>`,
  )
  return HttpServerResponse.text(html, {
    status: HTTP_OK,
    contentType: 'text/html; charset=utf-8',
    headers: consentHeaders(authRequest.redirectUri),
  })
}

const ConsentForm = Schema.Struct({
  consent_token: Schema.NonEmptyString,
  decision: Schema.Literals(['approve', 'deny']),
})
const decodeConsent = HttpIncomingMessage.schemaBodyUrlParams(ConsentForm)
const readConsentForm = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest
  const mediaType = request.headers['content-type']?.split(';')[0]?.trim().toLowerCase()
  if (mediaType !== 'application/x-www-form-urlencoded') {
    return Option.none()
  }
  return yield* decodeConsent(request).pipe(Effect.option)
})

export const oauthRoutes = [
  authenticatedRoute('GET', '/oauth/authorize', (httpContext) =>
    Effect.gen(function* () {
      const user = consentingUser(httpContext)
      if (!user) {
        return errorPage('signInRequired')
      }

      const signingKey = httpContext.env.JWT_SECRET
      if (!isNonEmptyText(signingKey)) {
        return errorPage('notConfigured')
      }

      const authRequest = yield* readAuthorizationRequest(httpContext)
      if (HttpServerResponse.isHttpServerResponse(authRequest)) {
        return authRequest
      }

      const consent = readConsentRequest(authRequest)
      if (HttpServerResponse.isHttpServerResponse(consent)) {
        return consent
      }

      // Read back for display only — parseAuthRequest already validated it.
      const client = yield* Effect.tryPromise({
        try: async () => helpers(httpContext).lookupClient(authRequest.clientId),
        catch: (error) => error,
      })
      if (!client) {
        return errorPage('unknownApplication')
      }

      const workspace = yield* consentWorkspace(httpContext, consent.workspaceId)
      if (Option.isNone(workspace)) {
        /*
         * Rendered locally, not redirected: whether this user is a member of that
         * workspace is not the client's business, and an `access_denied` bounce would
         * tell it. The human is the one who needs to know, and they are right here.
         */
        return errorPage('workspaceUnavailable')
      }

      const token = yield* signConsentToken(
        { userId: user.id, workspaceId: workspace.value.id, scopes: consent.scopes, authRequest },
        signingKey,
      )
      return renderConsent({ user, token, authRequest, consent, client, workspace: workspace.value })
    }),
  ),
  authenticatedRoute('POST', '/oauth/authorize', (httpContext) =>
    Effect.gen(function* () {
      const user = consentingUser(httpContext)
      if (!user) {
        return errorPage('signInRequired')
      }

      const signingKey = httpContext.env.JWT_SECRET
      if (!isNonEmptyText(signingKey)) {
        return errorPage('notConfigured')
      }

      const form = yield* readConsentForm
      if (Option.isNone(form)) {
        return errorPage('expiredRequest')
      }
      const verified = yield* verifyConsentToken(form.value.consent_token, user.id, signingKey)
      if (Option.isNone(verified)) {
        return errorPage('expiredRequest')
      }

      const payload = verified.value
      if (form.value.decision === 'deny') {
        /*
         * Safe to redirect: this redirect_uri came out of parseAuthRequest, which
         * validated it against the client's registered set, and the signature above
         * proves it has not been altered since. Telling the client explicitly beats
         * leaving it waiting on a callback that will never arrive.
         */
        return authorizationFailure(
          new AuthorizationError('access_denied', {
            description: 'The user declined the request',
            redirectUri: payload.authRequest.redirectUri,
            state: payload.authRequest.state,
            issuer: payload.authRequest.issuer,
          }),
        )
      }

      if (Option.isNone(yield* consentWorkspace(httpContext, payload.workspaceId))) {
        return errorPage('workspaceUnavailable')
      }

      const { redirectTo } = yield* Effect.tryPromise({
        try: async () =>
          helpers(httpContext).completeAuthorization({
            request: payload.authRequest,
            userId: user.id,
            metadata: { workspaceId: payload.workspaceId, consentedAt: currentEpochSeconds() },
            scope: payload.scopes,
            /*
             * Carried on every request this grant authorizes; middleware/auth.ts turns it
             * back into projektor's own user + workspace + scope context.
             */
            props: {
              userId: user.id,
              email: user.email,
              name: user.name,
              workspaceId: payload.workspaceId,
              scopes: payload.scopes,
              clientId: payload.authRequest.clientId,
            },
            /*
             * The library defaults this to true, which would revoke the user's other grants
             * for the same client. Grants here are per-workspace by design, so the default
             * would mean connecting a second workspace silently disconnects the first.
             */
            revokeExistingGrants: false,
          }),
        catch: (error) => error,
      })

      return HttpServerResponse.redirect(redirectTo, { status: HTTP_FOUND })
    }),
  ),
]
