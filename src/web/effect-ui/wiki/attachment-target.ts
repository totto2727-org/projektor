import { Effect, Predicate } from 'effect'

import { HTTP_FORBIDDEN, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { Page } from '#contracts/web-schemas/wiki.ts'
import { coreResult } from '@/core.ts'
import type { BrowserCommandClient } from '@/server/browser-command.ts'
import { checkedPageRead, requireDataProject, requireDataWorkspace } from '@/server/data-context.ts'
import { ScopeError } from '@/server/errors.ts'
import type { FunctionContext } from '@/server/function-context.ts'

import { wikiHref, wikiPagePath } from './wiki-paths.ts'

export const wikiAttachmentTarget = Effect.fn('Web.wiki.attachmentTarget')(function* (
  { core, proof }: BrowserCommandClient,
  context: FunctionContext,
  id: string,
) {
  const workspace = yield* checkedPageRead(() => requireDataWorkspace(context.scope))
  const page = yield* coreResult(Page, core.webWikiPage(proof, id))
  if (page.id !== id) {
    return yield* new ScopeError(HTTP_NOT_FOUND, 'Wiki page not found.')
  }
  if (Predicate.isNotNullish(page.project_id)) {
    const projectId = page.project_id
    const project = yield* checkedPageRead(() => requireDataProject(context.scope, projectId, workspace.id))
    if (Predicate.isNotNullish(project.archived_at)) {
      return yield* new ScopeError(HTTP_FORBIDDEN, 'Archived projects cannot be changed.')
    }
  }
  const scope = { workspaceSlug: workspace.slug, projectId: page.project_id ?? '' }
  const back = wikiHref(scope, wikiPagePath(page.slug))
  return { workspace, page, back }
})
