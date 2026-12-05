import { String, Predicate, Effect } from 'effect'
import { makeCoreClient } from 'projektor/core-client'
import type React from 'react'

import { HTTP_GONE, HTTP_NOT_FOUND, HTTP_INTERNAL_SERVER_ERROR } from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { SharedIssue } from '#contracts/web-schemas/share.ts'
import { deploymentBrand } from '@/brand.ts'
import { renderMarkdownEffect } from '@/components/markdown/effect.ts'
import { coreResult } from '@/core.ts'
import type { Env, PageFailure } from '@/request.ts'
import { ApiError } from '@/server/errors.ts'

import { layerBrand } from './brand.ts'
import { ShareView, ErrorState } from './share-view.tsx'

const SHARE_STYLES = `
@font-face { font-family: 'Projektor Mono'; src: url('/fonts/MonaspaceNeon-Variable.woff2') format('woff2-variations'); font-weight: 400 700; font-style: normal; font-display: swap; unicode-range: U+0020-007E, U+00A0-00FF, U+0100-017F, U+20AC, U+2000-206F, U+2190-21FF, U+2200-22FF, U+2500-257F, U+2580-259F, U+25A0-25FF, U+2713, U+2715, U+2717; }
.share-page, .share-page *, .share-page *::before, .share-page *::after { box-sizing: border-box; }
.share-page { min-height: 100vh; background: var(--bg); color: var(--text); font-family: 'Projektor Mono', ui-monospace, 'Cascadia Code', 'Fira Code', monospace; line-height: 1.5; -webkit-font-smoothing: antialiased; }
.share-page .page-wrap { width: 100%; max-width: 720px; margin: 0 auto; }
.share-page .badge { display: inline-flex; align-items: center; padding: 0.125rem 0.5rem; border-radius: 4px; font-size: 0.75rem; font-weight: 500; white-space: nowrap; }
.share-page .prose { line-height: 1.7; }
.share-page .prose h1, .share-page .prose h2, .share-page .prose h3 { margin-top: 1.5em; margin-bottom: 0.5em; font-weight: 700; }
.share-page .prose p { margin: 0.75em 0; }
.share-page .prose ul, .share-page .prose ol { padding-left: 1.5em; margin: 0.5em 0; }
.share-page .prose code { font-family: inherit; font-size: 0.875em; background: var(--code-bg); color: var(--code-color); padding: 0.1em 0.3em; border-radius: 3px; }
.share-page .prose pre { background: var(--code-bg); padding: 1em; border-radius: 6px; overflow-x: auto; }
.share-page .prose pre code { background: none; padding: 0; }
.share-page .prose a { color: var(--accent); }
.share-page .prose table { width: 100%; border-collapse: collapse; }
.share-page .prose .table-scroll { overflow-x: auto; }
.share-page .prose thead { border-bottom: 1px solid var(--border); }
.share-page .prose thead th { font-weight: 600; text-align: left; padding: 0.4em 0.75em; }
.share-page .prose tbody td { padding: 0.4em 0.75em; }
.share-page .prose tbody tr { border-bottom: 1px solid var(--border); }
.share-page .prose tbody tr:last-child { border-bottom: none; }
.share-page .prose blockquote { border-left: 3px solid var(--border); margin: 0.75em 0; padding: 0.25em 1em; color: var(--text-muted); }
`

/**
 * Token-authorized public view. Never requests a protected workspace/session lookup.
 *
 * @param {Pick<Env, 'CORE' | 'BRAND_NAME' | 'BRAND_MARK' | 'BRAND_ACCENT' | 'BRAND_ON_ACCENT' | 'BRAND_LOGO_URL'>} env
 *   The Core binding and deployment branding available to the public page.
 * @param {URL} url The request URL, which can supply the share token as a query parameter.
 * @param {Readonly<Record<string, string | undefined>>} params The route parameters. A token in the path takes precedence over the query.
 * @returns {Effect.Effect<React.ReactElement, PageFailure>} An effect that renders the shared issue or its public not-found view.
 */
export const renderShare = function renderShare(
  env: Pick<Env, 'CORE' | 'BRAND_NAME' | 'BRAND_MARK' | 'BRAND_ACCENT' | 'BRAND_ON_ACCENT' | 'BRAND_LOGO_URL'>,
  url: URL,
  params: Readonly<Record<string, string | undefined>> = {},
): Effect.Effect<React.ReactElement, PageFailure> {
  return Effect.gen(function* () {
    const shareToken = params.token ?? url.searchParams.get('token')
    if (Predicate.isNullish(shareToken) || String.isEmpty(shareToken)) {
      return <ErrorState error='not_found' />
    }
    const issue = yield* coreResult(SharedIssue, makeCoreClient(env.CORE).webSharedIssue(shareToken)).pipe(
      Effect.catchIf(
        (cause) => [HTTP_NOT_FOUND, HTTP_GONE].includes(cause.status),
        () => Effect.void,
      ),
    )
    const base = deploymentBrand(env)
    if (!issue) {
      return <ErrorState error='not_found' />
    }
    const renderedBody = yield* renderMarkdownEffect(issue.body ?? '').pipe(
      Effect.mapError(
        (cause) =>
          new ApiError({
            kind: 'request',
            status: HTTP_INTERNAL_SERVER_ERROR,
            message: cause.message,
            cause: cause.cause,
          }),
      ),
    )
    const brand = layerBrand(base, issue.brand)
    // oxlint-disable-next-line react-perf/jsx-no-new-object-as-prop -- Brand colors and font are specific to this SSR request.
    const style: React.CSSProperties = {
      ...(isNonEmptyText(brand.accent)
        ? {
            '--accent': brand.accent,
            '--light-accent': brand.accent,
            '--dark-accent': brand.accent,
          }
        : {}),
      ...(isNonEmptyText(brand.onAccent)
        ? {
            '--on-accent': brand.onAccent,
            '--light-on-accent': brand.onAccent,
            '--dark-on-accent': brand.onAccent,
          }
        : {}),
      ...(isNonEmptyText(brand.fontFamily) ? { fontFamily: brand.fontFamily } : {}),
    }
    return (
      <div className='share-page' style={style}>
        <title>{`Shared Issue - ${brand.name}`}</title>
        <meta name='description' content={`Shared issue from ${brand.name}.`} />
        <meta property='og:title' content={`Shared Issue - ${brand.name}`} />
        <meta property='og:description' content={`Shared issue from ${brand.name}.`} />
        <link rel='icon' href={brand.logoUrl ?? '/favicon.svg'} />
        <link rel='apple-touch-icon' href={brand.logoUrl ?? '/icon-192.png'} />
        {isNonEmptyText(brand.fontUrl) && <link rel='stylesheet' href={brand.fontUrl} />}
        <style>{SHARE_STYLES}</style>
        <div className='page-wrap'>
          <ShareView issue={issue} renderedBody={renderedBody} />
        </div>
      </div>
    )
  })
}
