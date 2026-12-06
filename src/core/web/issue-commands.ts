import { Effect } from 'effect'
import type { Schema } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import * as comments from '#commands/comments.ts'
import * as files from '#commands/files.ts'
import * as links from '#commands/issue-links.ts'
import * as issues from '#commands/issues.ts'
import { createShareToken } from '#commands/share.ts'
import * as sprints from '#commands/sprints.ts'
import type { ServiceCtx } from '#commands/types.ts'
import type { CorePlatformServices } from '#contracts/runtime-platform.ts'
import type { CoreReply } from '#core/contract.ts'
import { coreReply } from '#core/contract.ts'
import type { CoreEnvironment } from '#core/environment.ts'
import type { BrowserAuthServices } from '#services/authentication.ts'

import {
  CommandIdSchema,
  CommandOkSchema,
  CreatedIssueSchema,
  CreatedLinkAttachmentSchema,
  ShareTokenSchema,
} from './command-contract.ts'
import type { BrowserCommand } from './command-contract.ts'
import { browserEffectCommand } from './command.ts'

interface IssueCommandHandlers<R> {
  webCreateIssue: (proof: BrowserCommand, input: unknown) => CoreReply<R | CorePlatformServices>
  webUpdateIssue: (proof: BrowserCommand, id: string, input: unknown) => CoreReply<R | CorePlatformServices>
  webAddComment: (proof: BrowserCommand, input: unknown) => CoreReply<R | CorePlatformServices>
  webUpdateComment: (proof: BrowserCommand, input: unknown) => CoreReply<R | CorePlatformServices>
  webDeleteComment: (proof: BrowserCommand, input: unknown) => CoreReply<R | CorePlatformServices>
  webCreateIssueLink: (proof: BrowserCommand, input: unknown) => CoreReply<R | CorePlatformServices>
  webDeleteIssueLink: (proof: BrowserCommand, input: unknown) => CoreReply<R | CorePlatformServices>
  webCreateShareToken: (proof: BrowserCommand, issueId: string) => CoreReply<R | CorePlatformServices>
  webCreateLinkAttachment: (proof: BrowserCommand, input: unknown) => CoreReply<R | CorePlatformServices>
  webDeleteStoredAttachment: (proof: BrowserCommand, id: string) => CoreReply<R | CorePlatformServices>
  webSetAttachmentReviewStatus: (proof: BrowserCommand, input: unknown) => CoreReply<R | CorePlatformServices>
  webUpdateSprint: (proof: BrowserCommand, id: string, input: unknown) => CoreReply<R | CorePlatformServices>
}

export const makeIssueCommandHandlers = <R>(
  envSource: Effect.Effect<CoreEnvironment, never, R>,
): IssueCommandHandlers<R> => {
  const reply = function reply<S extends Schema.Top, A>(
    { name, schema }: { name: string; schema: S },
    proof: BrowserCommand,
    operation: (ctx: ServiceCtx) => Promise<A> | Effect.Effect<A, unknown, SecureRandom.SecureRandom>,
  ): CoreReply<R | BrowserAuthServices, S> {
    return Effect.flatMap(envSource, (env) =>
      coreReply(
        name,
        schema,
        browserEffectCommand(env, proof, (ctx) => {
          const result = operation(ctx)
          return Effect.isEffect(result) ? result : Effect.promise(async () => result)
        }),
      ),
    )
  }
  return {
    webCreateIssue: (proof: BrowserCommand, input: unknown): CoreReply<R | CorePlatformServices> =>
      reply({ name: 'webCreateIssue', schema: CreatedIssueSchema }, proof, (ctx) => issues.createIssue(ctx, input)),
    webUpdateIssue: (proof: BrowserCommand, id: string, input: unknown): CoreReply<R | CorePlatformServices> =>
      reply({ name: 'webUpdateIssue', schema: CommandOkSchema }, proof, (ctx) => issues.updateIssue(ctx, id, input)),
    webAddComment: (proof: BrowserCommand, input: unknown): CoreReply<R | CorePlatformServices> =>
      reply({ name: 'webAddComment', schema: CommandIdSchema }, proof, (ctx) => comments.addComment(ctx, input)),
    webUpdateComment: (proof: BrowserCommand, input: unknown): CoreReply<R | CorePlatformServices> =>
      reply({ name: 'webUpdateComment', schema: CommandOkSchema }, proof, async (ctx) =>
        comments.updateComment(ctx, input),
      ),
    webDeleteComment: (proof: BrowserCommand, input: unknown): CoreReply<R | CorePlatformServices> =>
      reply({ name: 'webDeleteComment', schema: CommandOkSchema }, proof, async (ctx) =>
        comments.deleteComment(ctx, input),
      ),
    webCreateIssueLink: (proof: BrowserCommand, input: unknown): CoreReply<R | CorePlatformServices> =>
      reply({ name: 'webCreateIssueLink', schema: CommandIdSchema }, proof, (ctx) => links.createLink(ctx, input)),
    webDeleteIssueLink: (proof: BrowserCommand, input: unknown): CoreReply<R | CorePlatformServices> =>
      reply({ name: 'webDeleteIssueLink', schema: CommandOkSchema }, proof, async (ctx) =>
        links.deleteLink(ctx, input),
      ),
    webCreateShareToken: (proof: BrowserCommand, issueId: string): CoreReply<R | CorePlatformServices> =>
      reply({ name: 'webCreateShareToken', schema: ShareTokenSchema }, proof, async (ctx) =>
        createShareToken(ctx, issueId),
      ),
    webCreateLinkAttachment: (proof: BrowserCommand, input: unknown): CoreReply<R | CorePlatformServices> =>
      reply({ name: 'webCreateLinkAttachment', schema: CreatedLinkAttachmentSchema }, proof, (ctx) =>
        files.createLinkAttachment(ctx, input),
      ),
    webDeleteStoredAttachment: (proof: BrowserCommand, id: string): CoreReply<R | CorePlatformServices> =>
      reply({ name: 'webDeleteStoredAttachment', schema: CommandOkSchema }, proof, async (ctx) => {
        await files.deleteStoredAttachment(ctx, id)
        return { ok: true }
      }),
    webSetAttachmentReviewStatus: (proof: BrowserCommand, input: unknown): CoreReply<R | CorePlatformServices> =>
      reply({ name: 'webSetAttachmentReviewStatus', schema: CommandOkSchema }, proof, async (ctx) =>
        files.setAttachmentReviewStatus(ctx, input),
      ),
    webUpdateSprint: (proof: BrowserCommand, id: string, input: unknown): CoreReply<R | CorePlatformServices> =>
      reply({ name: 'webUpdateSprint', schema: CommandOkSchema }, proof, async (ctx) =>
        sprints.updateSprint(ctx, id, input),
      ),
  }
}
