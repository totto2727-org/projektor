import { Effect } from 'effect'
import type React from 'react'

import { WikiSeedDataSchema } from '#contracts/web-schemas/wiki.ts'
import type { RequestScope } from '#core/web/scope.ts'
import { loadBrand } from '@/brand.ts'
import { browserRequest, coreResult } from '@/core.ts'
import { RequestServices } from '@/request.ts'
import type { PageFailure } from '@/request.ts'

import { renderSeedMarkdown } from './render-seed-markdown.ts'
import { WikiPageClient } from './wiki-page-client.tsx'
import type { WikiSeed } from './wiki-page-client.tsx'

/**
 * Native Effront SSR keeps presentation and markdown rendering, never storage.
 *
 * @param {RequestScope} scope The workspace or project scope resolved for this request.
 * @param {URL} url The Wiki URL forwarded to Core for the page seed.
 * @param {Readonly<Record<string, string | undefined>>} params The route parameters, including the optional Wiki page slug.
 * @returns {Effect.Effect<React.ReactElement, PageFailure, RequestServices>} An effect that renders the Wiki page or the workspace selection message.
 */
export const renderWiki = function renderWiki(
  scope: RequestScope,
  url: URL,
  params: Readonly<Record<string, string | undefined>> = {},
): Effect.Effect<React.ReactElement, PageFailure, RequestServices> {
  return Effect.gen(function* () {
    const selected = scope.selection
    if (selected.kind !== 'project' && selected.kind !== 'workspace') {
      return (
        <section className='p-6 bg-surface border border-border rounded-lg'>
          <h1>Choose a workspace</h1>
          <p className='text-text-muted'>Select a workspace before opening the wiki.</p>
        </section>
      )
    }
    const services = yield* RequestServices
    const data = yield* coreResult(
      WikiSeedDataSchema,
      services.core.webWikiSeed(
        browserRequest(services.request),
        selected.workspace.id,
        url.toString(),
        params.slug,
        selected.kind === 'project' ? selected.project.id : undefined,
      ),
    )
    const renderedMarkdown = yield* renderSeedMarkdown(data)
    const brand = yield* loadBrand(services.env, scope, services.request)
    // oxlint-disable-next-line react-perf/jsx-no-new-object-as-prop -- The seed combines this request's wiki data, sanitized markdown and brand.
    const initial: WikiSeed = { ...data, renderedMarkdown, brandName: brand.name }
    return <WikiPageClient initial={initial} />
  })
}
