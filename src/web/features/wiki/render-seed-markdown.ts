import { Effect } from 'effect'

import { HTTP_INTERNAL_SERVER_ERROR } from '#contracts/http-status.ts'
import type { WikiSeedDataSchema } from '#contracts/web-schemas/wiki.ts'
import { renderMarkdownEffect } from '@/components/markdown/effect.ts'
import { ApiError } from '@/server/errors.ts'

import { stripFrontmatter } from './render-markdown.ts'

export const renderSeedMarkdown = function renderSeedMarkdown(
  data: typeof WikiSeedDataSchema.Type,
): Effect.Effect<Effect.Success<ReturnType<typeof renderMarkdownEffect>>, ApiError> {
  const wikiPages = (children: typeof data.tree): { title: string; slug: string }[] =>
    children.flatMap(({ title, slug, children: nested }) => [{ title, slug }, ...wikiPages(nested)])
  return renderMarkdownEffect(stripFrontmatter(data.page?.content ?? ''), {
    pages: wikiPages(data.tree),
    workspaceSlug: data.workspaceSlug,
    projectId: data.projectId,
  }).pipe(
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
}
