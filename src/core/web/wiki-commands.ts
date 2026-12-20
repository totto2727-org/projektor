import type { Types } from 'effect'
import { DateTime, Effect, Result, Schema } from 'effect'

import type { ServiceCtx } from '#commands/types.ts'
import * as drafts from '#commands/wiki-drafts.ts'
import { wikiRowFreshness } from '#commands/wiki-freshness.ts'
import * as wiki from '#commands/wiki.ts'
import { ApiError } from '#contracts/errors.ts'
import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { HTTP_BAD_REQUEST, HTTP_INTERNAL_SERVER_ERROR, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { omitUndefinedKeys } from '#contracts/inputs/common.ts'
import { VersionedWikiDraftInputSchema, WikiDraftRevisionInputSchema, wikiRevisionAt } from '#contracts/inputs/wiki.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import type { CorePlatformServices } from '#contracts/runtime-platform.ts'
import { checkedPageRead, requireDataWorkspace } from '#contracts/web-data.ts'
import {
  Created,
  Deleted,
  DraftState,
  DraftRevision,
  Ok,
  Page,
  Published,
  Restored,
  SavedDraft,
  Verified,
} from '#contracts/web-schemas/wiki.ts'
import type { CoreReply } from '#core/contract.ts'
import { coreFailure, coreReply } from '#core/contract.ts'
import type { CoreEnvironment } from '#core/environment.ts'
import * as data from '#services/wiki.ts'

import { loadBrowserScope, publicWebFailure } from './authentication.ts'
import type { BrowserCommand } from './command-contract.ts'
import { browserEffectCommand } from './command.ts'
import type { RequestScope } from './scope.ts'
import { readAuthorizedWikiPage } from './wiki-policy.ts'

type WikiCommand<R, Args extends unknown[] = []> = (
  proof: BrowserCommand,
  ...args: Args
) => CoreReply<R | CorePlatformServices>
interface WikiRevisionRestore {
  slug: string
  revisionId: string
  baseRevisionId: string
}

interface WikiCommandHandlers<R> {
  webWikiPage: WikiCommand<R, [slug: string]>
  webWikiDiff: WikiCommand<R, [slug: string, revisionId: string]>
  webWikiDraft: WikiCommand<R, [slug: string]>
  webCreateWikiPage: WikiCommand<R, [input: unknown]>
  webUpdateWikiPage: WikiCommand<R, [slug: string, input: unknown]>
  webPublishWikiPage: WikiCommand<R, [slug: string, input: unknown]>
  webSaveWikiDraft: WikiCommand<R, [slug: string, input: unknown]>
  webDiscardWikiDraft: WikiCommand<R, [slug: string, input: unknown]>
  webVerifyWikiPage: WikiCommand<R, [slug: string]>
  webDeleteWikiPage: WikiCommand<R, [slug: string, input: unknown]>
  webUndeleteWikiPage: WikiCommand<R, [id: string]>
  webRestoreWikiRevision: WikiCommand<R, [input: WikiRevisionRestore]>
}

export const WikiDiffSchema = Schema.Struct({ diff: Schema.String })

const importScope = function importScope(
  env: CoreEnvironment,
  proof: BrowserCommand,
): ReturnType<typeof loadBrowserScope> {
  return Effect.gen(function* () {
    const scope = yield* loadBrowserScope(env, proof.request, {
      workspaceHint: proof.workspaceSlug,
      projectHint: proof.projectId ?? '',
      requireWorkspace: true,
    })
    yield* checkedPageRead(() => requireDataWorkspace(scope))
    return scope
  })
}

const recoverPublishedDraft = (cause: unknown): typeof Published.Type => {
  hostDiagnostics.error('[core] wiki draft cleanup failed after publication', cause)
  return { ok: true }
}

const publishWikiPage = Effect.fn('publishWikiPage')(function* (ctx: ServiceCtx, slug: string, input: unknown) {
  const reserved = yield* drafts.beginWikiDraftPublish(ctx, slug, input)
  const { title, content, baseRevisionId } = reserved.input
  yield* wiki.updateWikiPage(ctx, slug, { title, content, baseRevision: wikiRevisionAt(baseRevisionId) })
  return yield* drafts.finishWikiDraftPublish(ctx, reserved.pageId, reserved.revision).pipe(
    Effect.catchDefect(Effect.fail),
    Effect.catch((error) => Effect.succeed(recoverPublishedDraft(error))),
  )
}, Effect.uninterruptible)

const restoreWikiRevision = Effect.fn('restoreWikiRevision')(function* (
  ctx: ServiceCtx,
  { slug, revisionId, baseRevisionId }: WikiRevisionRestore,
) {
  const page = yield* data.findWikiPage(ctx.db, ctx.workspaceId, slug)
  if (!page) {
    return yield* coreFailure(HTTP_NOT_FOUND, 'Wiki page not found.')
  }
  const revision = yield* data.getWikiRevision(ctx.db, ctx.workspaceId, { pageId: page.id, id: revisionId })
  if (!revision) {
    return yield* coreFailure(HTTP_NOT_FOUND, 'Revision not found.')
  }
  return yield* wiki.updateWikiPage(ctx, slug, {
    content: revision.content,
    baseRevision: wikiRevisionAt(baseRevisionId),
    summary: `Restored from revision dated ${DateTime.formatIso(DateTime.fromEpochSeconds(revision.created_at))}`,
  })
}, Effect.uninterruptible)

const makeMutationHandler = function makeMutationHandler<R>(envSource: Effect.Effect<CoreEnvironment, never, R>) {
  return function mutation<S extends Schema.Top, Args extends unknown[], A>(
    name: string,
    schema: S,
    command: (ctx: ServiceCtx, ...args: Args) => Effect.Effect<A, unknown, CorePlatformServices>,
  ): WikiCommand<R | S['EncodingServices'], Args> {
    return (proof, ...args) =>
      Effect.flatMap(envSource, (env) =>
        coreReply(
          name,
          schema,
          browserEffectCommand(env, proof, (ctx) => command(ctx, ...args)),
        ),
      )
  }
}

const makeReadPageHandler = function makeReadPageHandler<R>(envSource: Effect.Effect<CoreEnvironment, never, R>) {
  return function readPage<S extends Schema.Top, Args extends unknown[], A, E>(
    name: string,
    schema: S,
    project: (
      authorized: Effect.Success<ReturnType<typeof readAuthorizedWikiPage>>,
      scope: RequestScope,
      ...args: Args
    ) => Effect.Effect<A, E>,
  ): WikiCommand<R | S['EncodingServices'], [slug: string, ...Args]> {
    return (proof, slug, ...args) =>
      Effect.flatMap(envSource, (env) =>
        coreReply(
          name,
          schema,
          Effect.gen(function* () {
            const scope = yield* importScope(env, proof)
            return yield* readAuthorizedWikiPage(env.DB, scope, slug).pipe(
              Effect.flatMap((authorized) => project(authorized, scope, ...args)),
              Effect.mapError(publicWebFailure),
            )
          }),
        ),
      )
  }
}

const readWikiCommandHandlers = function readWikiCommandHandlers<R>(
  envSource: Effect.Effect<CoreEnvironment, never, R>,
): Types.Simplify<Pick<WikiCommandHandlers<R>, 'webWikiPage' | 'webWikiDiff' | 'webWikiDraft'>> {
  const readPage = makeReadPageHandler(envSource)
  return {
    webWikiPage: readPage('webWikiPage', Page, ({ workspace, page, db }) =>
      Effect.gen(function* () {
        return {
          ...page,
          ...fieldsInOrder([
            ['revisionId', yield* data.getLatestWikiRevisionId(db, workspace.id, page.id)],
            ['freshness', wikiRowFreshness(page)],
          ]),
        }
      }),
    ),
    webWikiDiff: readPage('webWikiDiff', WikiDiffSchema, ({ workspace, page, db }, _scope, revisionId: string) =>
      Effect.gen(function* () {
        const revision = yield* data.getWikiRevision(db, workspace.id, { pageId: page.id, id: revisionId })
        if (!revision) {
          return yield* new ApiError({ kind: 'http', status: HTTP_NOT_FOUND, message: 'Revision not found.' })
        }
        return { diff: data.buildUnifiedDiff(revision.content, page.content) }
      }),
    ),
    webWikiDraft: readPage('webWikiDraft', DraftState, ({ workspace, page, db }, scope) =>
      Effect.tryPromise({
        catch: (cause) =>
          new ApiError({
            kind: 'network',
            status: HTTP_INTERNAL_SERVER_ERROR,
            message: 'Could not read the saved draft.',
            cause,
          }),
        try: async () =>
          drafts.readWikiDraftState(
            db,
            fieldsInOrder([
              ['workspaceId', workspace.id],
              ['pageId', page.id],
              ['userId', scope.user.id],
            ]),
          ),
      }),
    ),
  }
}

const decodeVersionedWikiDraft = Schema.decodeUnknownResult(VersionedWikiDraftInputSchema, {
  onExcessProperty: 'error',
})
const decodeWikiDraftRevision = Schema.decodeUnknownResult(WikiDraftRevisionInputSchema, { onExcessProperty: 'error' })

const mutationWikiCommandHandlers = function mutationWikiCommandHandlers<R>(
  envSource: Effect.Effect<CoreEnvironment, never, R>,
): Types.Simplify<
  Pick<
    WikiCommandHandlers<R>,
    | 'webCreateWikiPage'
    | 'webUpdateWikiPage'
    | 'webPublishWikiPage'
    | 'webSaveWikiDraft'
    | 'webDiscardWikiDraft'
    | 'webVerifyWikiPage'
    | 'webDeleteWikiPage'
    | 'webUndeleteWikiPage'
    | 'webRestoreWikiRevision'
  >
> {
  const mutation = makeMutationHandler(envSource)
  return {
    webCreateWikiPage: mutation('webCreateWikiPage', Created, wiki.createWikiPage),
    webUpdateWikiPage: mutation('webUpdateWikiPage', Ok, wiki.updateWikiPage),
    webPublishWikiPage: mutation('webPublishWikiPage', Published, publishWikiPage),
    webSaveWikiDraft: mutation('webSaveWikiDraft', SavedDraft, (ctx, slug: string, input: unknown) => {
      const parsed = decodeVersionedWikiDraft(omitUndefinedKeys(input))
      if (Result.isFailure(parsed)) {
        return Effect.fail(coreFailure(HTTP_BAD_REQUEST, 'A draft revision precondition is required.'))
      }
      return drafts.saveWikiDraft(ctx, slug, parsed.success)
    }),
    webDiscardWikiDraft: mutation('webDiscardWikiDraft', DraftRevision, (ctx, slug: string, input: unknown) => {
      const parsed = decodeWikiDraftRevision(omitUndefinedKeys(input))
      if (Result.isFailure(parsed)) {
        return Effect.fail(coreFailure(HTTP_BAD_REQUEST, 'A draft revision precondition is required.'))
      }
      return drafts.discardWikiDraft(ctx, slug, parsed.success)
    }),
    webVerifyWikiPage: mutation('webVerifyWikiPage', Verified, wiki.verifyWikiPage),
    webDeleteWikiPage: mutation('webDeleteWikiPage', Deleted, wiki.deleteWikiPage),
    webUndeleteWikiPage: mutation('webUndeleteWikiPage', Restored, (ctx, id: string) => wiki.undeleteWikiPage(ctx, id)),
    webRestoreWikiRevision: mutation('webRestoreWikiRevision', Ok, restoreWikiRevision),
  }
}

export const makeWikiCommandHandlers = <R>(
  envSource: Effect.Effect<CoreEnvironment, never, R>,
): Types.Simplify<WikiCommandHandlers<R>> => ({
  ...readWikiCommandHandlers(envSource),
  ...mutationWikiCommandHandlers(envSource),
})
