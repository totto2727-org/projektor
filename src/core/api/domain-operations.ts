import { Effect } from 'effect'
import { SecureRandom } from 'effect/crypto'

import * as messages from '#commands/agent-messages.ts'
import * as agents from '#commands/agents.ts'
import * as heatmap from '#commands/code-heatmap.ts'
import * as comments from '#commands/comments.ts'
import * as fields from '#commands/custom-fields.ts'
import * as sources from '#commands/feedback-sources.ts'
import * as feedback from '#commands/feedback.ts'
import * as claims from '#commands/file-claims.ts'
import * as files from '#commands/files.ts'
import * as metrics from '#commands/flow-metrics.ts'
import * as groups from '#commands/groups.ts'
import * as leases from '#commands/issue-leases.ts'
import * as links from '#commands/issue-links.ts'
import { getIssue } from '#commands/issue-read.ts'
import * as issues from '#commands/issues.ts'
import * as oauth from '#commands/oauth.ts'
import * as compose from '#commands/playbook-compose.ts'
import * as playbooks from '#commands/playbooks.ts'
import * as activity from '#commands/project-activity.ts'
import * as projects from '#commands/projects.ts'
import * as share from '#commands/share.ts'
import * as sprints from '#commands/sprints.ts'
import * as statuses from '#commands/task-statuses.ts'
import * as types from '#commands/task-types.ts'
import type { ServiceCtx } from '#commands/types.ts'
import * as drafts from '#commands/wiki-drafts.ts'
import * as wikiLinks from '#commands/wiki-links.ts'
import { readWikiPage } from '#commands/wiki-page-read.ts'
// oxlint-disable-next-line import/max-dependencies -- Core registers named RPC methods with their domain commands, capability checks, and public result schemas here.
import * as watchers from '#commands/wiki-watchers.ts'
import * as wiki from '#commands/wiki.ts'
import * as workflow from '#commands/workflow.ts'
import * as workspaces from '#commands/workspaces.ts'
import { ApiResults } from '#contracts/api-results.ts'
import { HTTP_FORBIDDEN } from '#contracts/http-status.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { encodeWorkspaceBrand } from '#contracts/workspace-brand.ts'
import { requireCoreCapability, resolveCorePrincipal, resolveCoreServiceCtx } from '#core/authorization.ts'
import type { CoreActor } from '#core/authorization.ts'
import { coreFailure, coreReply } from '#core/contract.ts'
import type { CoreReply } from '#core/contract.ts'
import { publicDomainFailure } from '#core/domain-errors.ts'
import type { CoreEnvironment } from '#core/environment.ts'

const requireInteractive = function requireInteractive(ctx: ServiceCtx): void {
  if (ctx.auth?.kind !== 'human' || (ctx.auth.method !== 'access' && ctx.auth.method !== 'dev')) {
    throw coreFailure(HTTP_FORBIDDEN, 'Personal credentials require a signed-in browser session')
  }
}

interface DomainFactory<R> {
  operation: <Args extends unknown[], A>(
    name: keyof typeof ApiResults,
    capability: 'read' | 'write',
    command: (ctx: ServiceCtx, ...args: Args) => A | Promise<A>,
  ) => (actor: CoreActor, workspaceId: string, ...args: Args) => CoreReply<R>
  effectOperation: <Args extends unknown[], A>(
    name: keyof typeof ApiResults,
    capability: 'read' | 'write',
    command: (ctx: ServiceCtx, ...args: Args) => Effect.Effect<A, unknown>,
  ) => (actor: CoreActor, workspaceId: string, ...args: Args) => CoreReply<R>
  cryptoOperation: <Args extends unknown[], A>(
    name: keyof typeof ApiResults,
    capability: 'read' | 'write',
    command: (ctx: ServiceCtx, ...args: Args) => Effect.Effect<A, unknown, SecureRandom.SecureRandom>,
  ) => (actor: CoreActor, workspaceId: string, ...args: Args) => CoreReply<R>
  personalCredential: <Args extends unknown[], A>(
    name: 'apiListConnectorGrants' | 'apiRevokeConnectorGrant' | 'apiCreateToken' | 'apiRevokeToken',
    capability: 'read' | 'write',
    command: (env: CoreEnvironment, ctx: ServiceCtx, ...args: Args) => Promise<A> | Effect.Effect<A, unknown>,
  ) => (actor: CoreActor, workspaceId: string, ...args: Args) => CoreReply<R>
  globalRead: <Args extends unknown[], A>(
    name: 'apiListPlaybooks' | 'apiGetPlaybook' | 'apiGetWorkflow',
    command: (...args: Args) => A | Promise<A>,
  ) => (actor: CoreActor, ...args: Args) => CoreReply<R>
}

const makeDomainFactory = function makeDomainFactory<R>(
  envSource: Effect.Effect<CoreEnvironment, never, R>,
): DomainFactory<R> {
  return {
    operation(name, capability, command) {
      return (actor, workspaceId, ...args) =>
        coreReply(
          name,
          ApiResults[name],
          Effect.flatMap(envSource, (env) =>
            Effect.tryPromise({
              catch: publicDomainFailure,
              try: async () => {
                const ctx = await resolveCoreServiceCtx(actor, { workspaceId, requiredCapability: capability }, env)
                return command(ctx, ...args)
              },
            }),
          ),
        )
    },
    effectOperation(name, capability, command) {
      return (actor, workspaceId, ...args) =>
        coreReply(
          name,
          ApiResults[name],
          Effect.gen(function* () {
            const env = yield* envSource
            const ctx = yield* Effect.promise(async () =>
              resolveCoreServiceCtx(actor, { workspaceId, requiredCapability: capability }, env),
            )
            return yield* command(ctx, ...args)
          }).pipe(Effect.catchDefect(Effect.fail), Effect.mapError(publicDomainFailure)),
        )
    },
    cryptoOperation(name, capability, command) {
      return this.effectOperation(name, capability, (ctx, ...args) =>
        command(ctx, ...args).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
      )
    },
    personalCredential(name, capability, command) {
      return (actor, workspaceId, ...args) =>
        coreReply(
          name,
          ApiResults[name],
          Effect.gen(function* () {
            const env = yield* envSource
            const ctx = yield* Effect.promise(async () =>
              resolveCoreServiceCtx(actor, { workspaceId, requiredCapability: capability }, env),
            )
            requireInteractive(ctx)
            const result = command(env, ctx, ...args)
            return Effect.isEffect(result) ? yield* result : yield* Effect.promise(async () => result)
          }).pipe(Effect.catchDefect(Effect.fail), Effect.mapError(publicDomainFailure)),
        )
    },
    globalRead(name, command) {
      return (actor, ...args) =>
        coreReply(
          name,
          ApiResults[name],
          Effect.flatMap(envSource, (env) =>
            Effect.tryPromise({
              catch: publicDomainFailure,
              try: async () => {
                const principal = await resolveCorePrincipal(actor, env)
                requireCoreCapability(principal, 'read')
                return command(...args)
              },
            }),
          ),
        )
    },
  }
}

// oxlint-disable-next-line typescript/explicit-function-return-type -- Literal tuples infer each handler signature and ambient R; MCP parity reads their entries.
const makeCollaborationHandlers = function makeCollaborationHandlers<R>(factory: DomainFactory<R>) {
  const { operation } = factory
  return fieldsInOrder([
    ['apiRegisterAgent', factory.effectOperation('apiRegisterAgent', 'write', agents.registerAgent)],
    ['apiStartWork', factory.effectOperation('apiStartWork', 'write', agents.startWork)],
    ['apiHeartbeatAgent', operation('apiHeartbeatAgent', 'write', agents.heartbeatAgent)],
    ['apiEndAgent', operation('apiEndAgent', 'write', agents.endAgent)],
    ['apiFinishWork', factory.cryptoOperation('apiFinishWork', 'write', agents.finishWork)],
    ['apiListActiveAgents', factory.effectOperation('apiListActiveAgents', 'read', agents.listActiveAgents)],
    ['apiPostMessage', factory.effectOperation('apiPostMessage', 'write', messages.postMessage)],
    ['apiListMessages', operation('apiListMessages', 'read', messages.listMessages)],
    ['apiGetCodeHeatmap', operation('apiGetCodeHeatmap', 'read', heatmap.getCodeHeatmap)],
    ['apiListComments', factory.effectOperation('apiListComments', 'read', comments.listComments)],
    ['apiAddComment', factory.cryptoOperation('apiAddComment', 'write', comments.addComment)],
    ['apiUpdateComment', operation('apiUpdateComment', 'write', comments.updateComment)],
    ['apiDeleteComment', operation('apiDeleteComment', 'write', comments.deleteComment)],
    ['apiListCustomFieldDefs', operation('apiListCustomFieldDefs', 'read', fields.listCustomFieldDefs)],
    [
      'apiCreateCustomFieldDef',
      factory.cryptoOperation('apiCreateCustomFieldDef', 'write', fields.createCustomFieldDef),
    ],
    ['apiUpdateCustomFieldDef', operation('apiUpdateCustomFieldDef', 'write', fields.updateCustomFieldDef)],
    ['apiDeleteCustomFieldDef', operation('apiDeleteCustomFieldDef', 'write', fields.deleteCustomFieldDef)],
    ['apiListFeedback', operation('apiListFeedback', 'read', feedback.listFeedback)],
    ['apiUpdateFeedbackStatus', operation('apiUpdateFeedbackStatus', 'write', feedback.updateFeedbackStatus)],
    ['apiConvertFeedbackToIssue', operation('apiConvertFeedbackToIssue', 'write', feedback.convertFeedbackToIssue)],
    ['apiBulkMarkReviewed', operation('apiBulkMarkReviewed', 'write', feedback.bulkMarkReviewed)],
    ['apiBulkConvertToIssue', operation('apiBulkConvertToIssue', 'write', feedback.bulkConvertToIssue)],
    ['apiGetFeedbackSummary', operation('apiGetFeedbackSummary', 'read', feedback.getFeedbackSummary)],
    ['apiCreateFeedbackSource', operation('apiCreateFeedbackSource', 'write', sources.createFeedbackSource)],
    ['apiListFeedbackSources', operation('apiListFeedbackSources', 'read', sources.listFeedbackSources)],
    ['apiGetFeedbackSource', operation('apiGetFeedbackSource', 'read', sources.getFeedbackSource)],
    ['apiUpdateFeedbackSource', operation('apiUpdateFeedbackSource', 'write', sources.updateFeedbackSource)],
    [
      'apiRotateFeedbackSourceToken',
      operation('apiRotateFeedbackSourceToken', 'write', sources.rotateFeedbackSourceToken),
    ],
    ['apiRevokeFeedbackSource', operation('apiRevokeFeedbackSource', 'write', sources.revokeFeedbackSource)],
    ['apiClaimFiles', factory.effectOperation('apiClaimFiles', 'write', claims.claimFiles)],
    ['apiReleaseFiles', operation('apiReleaseFiles', 'write', claims.releaseFiles)],
    ['apiListFileClaims', factory.effectOperation('apiListFileClaims', 'read', claims.listFileClaims)],
    ['apiListAttachments', factory.effectOperation('apiListAttachments', 'read', files.listAttachments)],
    [
      'apiCreateLinkAttachment',
      factory.cryptoOperation('apiCreateLinkAttachment', 'write', files.createLinkAttachment),
    ],
    ['apiGetAttachment', factory.effectOperation('apiGetAttachment', 'read', files.getAttachment)],
    ['apiDeleteAttachment', operation('apiDeleteAttachment', 'write', files.deleteAttachment)],
    [
      'apiSetAttachmentReviewStatus',
      operation('apiSetAttachmentReviewStatus', 'write', files.setAttachmentReviewStatus),
    ],
    ['apiGetFlowMetrics', operation('apiGetFlowMetrics', 'read', metrics.getFlowMetrics)],
    ['apiListGroups', factory.effectOperation('apiListGroups', 'read', groups.listGroups)],
    ['apiGetGroup', factory.effectOperation('apiGetGroup', 'read', groups.getGroup)],
    ['apiListMemberGroups', factory.effectOperation('apiListMemberGroups', 'read', groups.listMemberGroups)],
    ['apiCreateGroup', factory.cryptoOperation('apiCreateGroup', 'write', groups.createGroup)],
    ['apiUpdateGroup', operation('apiUpdateGroup', 'write', groups.updateGroup)],
    ['apiDeleteGroup', operation('apiDeleteGroup', 'write', groups.deleteGroup)],
    ['apiAddGroupMember', operation('apiAddGroupMember', 'write', groups.addGroupMember)],
    ['apiRemoveGroupMember', operation('apiRemoveGroupMember', 'write', groups.removeGroupMember)],
    ['apiSetGroupGrant', operation('apiSetGroupGrant', 'write', groups.setGroupGrant)],
    ['apiRemoveGroupGrant', operation('apiRemoveGroupGrant', 'write', groups.removeGroupGrant)],
    ['apiClaimIssue', factory.effectOperation('apiClaimIssue', 'write', leases.claimIssue)],
    ['apiReleaseIssue', operation('apiReleaseIssue', 'write', leases.releaseIssue)],
    ['apiListIssueLeases', operation('apiListIssueLeases', 'read', leases.listIssueLeases)],
    ['apiCreateLink', factory.cryptoOperation('apiCreateLink', 'write', links.createLink)],
    ['apiDeleteLink', operation('apiDeleteLink', 'write', links.deleteLink)],
    ['apiListLinksForIssue', factory.effectOperation('apiListLinksForIssue', 'read', links.listLinksForIssue)],
  ])
}

// oxlint-disable-next-line typescript/explicit-function-return-type -- Literal tuples infer each handler signature and ambient R; MCP parity reads their entries.
const makeIssuesPlanningHandlers = function makeIssuesPlanningHandlers<R>(factory: DomainFactory<R>) {
  const { operation, globalRead } = factory
  return fieldsInOrder([
    ['apiListIssues', factory.effectOperation('apiListIssues', 'read', issues.listIssues)],
    ['apiResolveIssueIdParam', operation('apiResolveIssueIdParam', 'read', issues.resolveIssueIdParam)],
    ['apiGetIssue', factory.effectOperation('apiGetIssue', 'read', getIssue)],
    ['apiGetIssuesBatch', factory.effectOperation('apiGetIssuesBatch', 'read', issues.getIssuesBatch)],
    ['apiCreateIssue', factory.cryptoOperation('apiCreateIssue', 'write', issues.createIssue)],
    ['apiUpdateIssue', factory.cryptoOperation('apiUpdateIssue', 'write', issues.updateIssue)],
    ['apiDeleteIssue', factory.cryptoOperation('apiDeleteIssue', 'write', issues.deleteIssue)],
    [
      'apiGetPrioritizedIssues',
      factory.effectOperation('apiGetPrioritizedIssues', 'read', issues.getPrioritizedIssues),
    ],
    ['apiSearchIssues', factory.effectOperation('apiSearchIssues', 'read', issues.searchIssues)],
    ['apiComposePlaybook', operation('apiComposePlaybook', 'read', compose.composePlaybook)],
    ['apiListPlaybooks', globalRead('apiListPlaybooks', playbooks.listPlaybooks)],
    ['apiGetPlaybook', globalRead('apiGetPlaybook', playbooks.getPlaybook)],
    ['apiGetWorkflow', globalRead('apiGetWorkflow', workflow.getWorkflow)],
    ['apiListProjectActivity', operation('apiListProjectActivity', 'read', activity.listProjectActivity)],
    [
      'apiListProjectsInWorkspace',
      factory.effectOperation('apiListProjectsInWorkspace', 'read', projects.listProjects),
    ],
    ['apiGetProject', factory.effectOperation('apiGetProject', 'read', projects.getProject)],
    ['apiGetProjectBySlug', factory.effectOperation('apiGetProjectBySlug', 'read', projects.getProjectBySlug)],
    [
      'apiResolveProjectIdParam',
      factory.effectOperation('apiResolveProjectIdParam', 'read', projects.resolveProjectKey),
    ],
    [
      'apiResolveVisibleProjectIdParam',
      factory.effectOperation('apiResolveVisibleProjectIdParam', 'read', projects.resolveVisibleProject),
    ],
    ['apiCreateProject', factory.effectOperation('apiCreateProject', 'write', projects.createProject)],
    ['apiUpdateProject', operation('apiUpdateProject', 'write', projects.updateProject)],
    ['apiDeleteProject', operation('apiDeleteProject', 'write', projects.deleteProject)],
    ['apiCreateShareToken', operation('apiCreateShareToken', 'write', share.createShareToken)],
    ['apiRevokeShareToken', operation('apiRevokeShareToken', 'write', share.revokeShareToken)],
    ['apiListSprints', factory.effectOperation('apiListSprints', 'read', sprints.listSprints)],
    ['apiGetSprint', factory.effectOperation('apiGetSprint', 'read', sprints.getSprint)],
    ['apiCreateSprint', factory.cryptoOperation('apiCreateSprint', 'write', sprints.createSprint)],
    ['apiUpdateSprint', operation('apiUpdateSprint', 'write', sprints.updateSprint)],
    ['apiCompleteSprint', operation('apiCompleteSprint', 'write', sprints.completeSprint)],
    ['apiDeleteSprint', operation('apiDeleteSprint', 'write', sprints.deleteSprint)],
    ['apiMoveIssuesToSprint', operation('apiMoveIssuesToSprint', 'write', sprints.moveIssuesToSprint)],
    ['apiListTaskStatuses', operation('apiListTaskStatuses', 'read', statuses.listTaskStatuses)],
    ['apiCreateTaskStatus', factory.cryptoOperation('apiCreateTaskStatus', 'write', statuses.createTaskStatus)],
    ['apiUpdateTaskStatus', operation('apiUpdateTaskStatus', 'write', statuses.updateTaskStatus)],
    ['apiDeleteTaskStatus', operation('apiDeleteTaskStatus', 'write', statuses.deleteTaskStatus)],
    ['apiListTaskTypes', operation('apiListTaskTypes', 'read', types.listTaskTypes)],
    ['apiCreateTaskType', factory.cryptoOperation('apiCreateTaskType', 'write', types.createTaskType)],
    ['apiUpdateTaskType', operation('apiUpdateTaskType', 'write', types.updateTaskType)],
    ['apiDeleteTaskType', operation('apiDeleteTaskType', 'write', types.deleteTaskType)],
  ])
}

// oxlint-disable-next-line typescript/explicit-function-return-type -- Literal tuples infer each handler signature and ambient R; MCP parity reads their entries.
const makeWikiHandlers = function makeWikiHandlers<R>(factory: DomainFactory<R>) {
  const { operation } = factory
  return fieldsInOrder([
    ['apiListWikiPages', factory.effectOperation('apiListWikiPages', 'read', wiki.listWikiPages)],
    ['apiSearchWiki', factory.effectOperation('apiSearchWiki', 'read', wiki.searchWiki)],
    ['apiGetWikiPage', factory.effectOperation('apiGetWikiPage', 'read', readWikiPage)],
    ['apiGetWikiBacklinks', operation('apiGetWikiBacklinks', 'read', wiki.getWikiBacklinks)],
    ['apiListBrokenWikiLinks', operation('apiListBrokenWikiLinks', 'read', wikiLinks.listBrokenWikiLinks)],
    ['apiBackfillWikiLinks', operation('apiBackfillWikiLinks', 'write', wikiLinks.backfillWikiLinks)],
    ['apiPurgeExpiredWikiPages', operation('apiPurgeExpiredWikiPages', 'write', wiki.purgeExpiredWikiPages)],
    ['apiCreateWikiPage', factory.effectOperation('apiCreateWikiPage', 'write', wiki.createWikiPage)],
    ['apiUpdateWikiPage', factory.effectOperation('apiUpdateWikiPage', 'write', wiki.updateWikiPage)],
    ['apiVerifyWikiPage', factory.effectOperation('apiVerifyWikiPage', 'write', wiki.verifyWikiPage)],
    ['apiListStaleWikiPages', factory.effectOperation('apiListStaleWikiPages', 'read', wiki.listStaleWikiPages)],
    ['apiPatchWikiPage', factory.effectOperation('apiPatchWikiPage', 'write', wiki.patchWikiPage)],
    ['apiListWikiTemplates', factory.effectOperation('apiListWikiTemplates', 'read', wiki.listWikiTemplates)],
    ['apiDeleteWikiPage', factory.effectOperation('apiDeleteWikiPage', 'write', wiki.deleteWikiPage)],
    ['apiUndeleteWikiPage', operation('apiUndeleteWikiPage', 'write', wiki.undeleteWikiPage)],
    ['apiListWikiTrash', factory.effectOperation('apiListWikiTrash', 'read', wiki.listWikiTrash)],
    ['apiGetWikiTree', factory.effectOperation('apiGetWikiTree', 'read', wiki.getWikiTree)],
    ['apiListWikiRevisions', factory.effectOperation('apiListWikiRevisions', 'read', wiki.listWikiRevisions)],
    ['apiGetWikiRevision', factory.effectOperation('apiGetWikiRevision', 'read', wiki.getWikiRevision)],
    ['apiGetWikiRevisionDiff', factory.effectOperation('apiGetWikiRevisionDiff', 'read', wiki.getWikiRevisionDiff)],
    ['apiGetWikiDraft', operation('apiGetWikiDraft', 'read', drafts.getWikiDraft)],
    ['apiSaveWikiDraft', factory.effectOperation('apiSaveWikiDraft', 'write', drafts.saveWikiDraft)],
    ['apiDiscardWikiDraft', factory.effectOperation('apiDiscardWikiDraft', 'write', drafts.discardWikiDraft)],
    ['apiWatchWikiPage', factory.effectOperation('apiWatchWikiPage', 'write', watchers.watchWikiPage)],
    ['apiUnwatchWikiPage', operation('apiUnwatchWikiPage', 'write', watchers.unwatchWikiPage)],
    ['apiListWikiWatches', operation('apiListWikiWatches', 'read', watchers.listWikiWatches)],
    ['apiListWikiNotifications', operation('apiListWikiNotifications', 'read', watchers.listWikiNotifications)],
    [
      'apiMarkWikiNotificationsRead',
      operation('apiMarkWikiNotificationsRead', 'write', watchers.markWikiNotificationsRead),
    ],
    ['apiListWikiChanges', operation('apiListWikiChanges', 'read', watchers.listWikiChanges)],
  ])
}

// oxlint-disable-next-line typescript/explicit-function-return-type -- Literal tuples infer each handler signature and ambient R; MCP parity reads their entries.
const makeWorkspaceHandlers = function makeWorkspaceHandlers<R>(factory: DomainFactory<R>) {
  const { operation, personalCredential } = factory
  return fieldsInOrder([
    [
      'apiGetWorkspaceWithMembers',
      factory.effectOperation('apiGetWorkspaceWithMembers', 'read', workspaces.getWorkspaceWithMembers),
    ],
    ['apiUpdateWorkspace', operation('apiUpdateWorkspace', 'write', workspaces.updateWorkspace)],
    ['apiInviteMember', factory.effectOperation('apiInviteMember', 'write', workspaces.inviteMember)],
    ['apiRemoveMember', operation('apiRemoveMember', 'write', workspaces.removeMember)],
    ['apiUpdateMemberRole', operation('apiUpdateMemberRole', 'write', workspaces.updateMemberRole)],
    ['apiListTokens', factory.effectOperation('apiListTokens', 'read', workspaces.listTokens)],
    [
      'apiCreateToken',
      personalCredential('apiCreateToken', 'write', (_env, ctx, input: unknown) => workspaces.createToken(ctx, input)),
    ],
    [
      'apiRevokeToken',
      personalCredential('apiRevokeToken', 'write', async (_env, ctx, tokenId: string) =>
        workspaces.revokeToken(ctx, tokenId),
      ),
    ],
    [
      'apiListConnectorGrants',
      personalCredential('apiListConnectorGrants', 'read', async (env, ctx) => {
        const { oauthApi } = await import('#contracts/oauth-provider.ts')
        return oauth.listConnectorGrants(oauthApi(env), ctx.userId, ctx.workspaceId)
      }),
    ],
    [
      'apiRevokeConnectorGrant',
      personalCredential('apiRevokeConnectorGrant', 'write', async (env, ctx, grantId: string) => {
        const { oauthApi } = await import('#contracts/oauth-provider.ts')
        return oauth.revokeConnectorGrant(oauthApi(env), ctx, grantId)
      }),
    ],
    ['apiDeleteWorkspace', operation('apiDeleteWorkspace', 'write', workspaces.deleteWorkspace)],
    ['apiGetWorkspaceMcpInfo', operation('apiGetWorkspaceMcpInfo', 'read', workspaces.getWorkspaceMcpInfo)],
    [
      'apiGetWorkspaceBrand',
      factory.effectOperation('apiGetWorkspaceBrand', 'read', (ctx, slug: string) =>
        workspaces.getWorkspaceBrand(ctx, slug).pipe(Effect.flatMap(encodeWorkspaceBrand)),
      ),
    ],
    [
      'apiUpdateWorkspaceBrand',
      factory.effectOperation('apiUpdateWorkspaceBrand', 'write', (ctx, slug: string, input: unknown) =>
        workspaces.updateWorkspaceBrand(ctx, slug, input).pipe(Effect.flatMap(encodeWorkspaceBrand)),
      ),
    ],
    [
      'apiDeleteWorkspaceLogo',
      factory.effectOperation('apiDeleteWorkspaceLogo', 'write', workspaces.deleteWorkspaceLogo),
    ],
  ])
}

export const makeApiDomainHandlers = function makeApiDomainHandlers<R>(
  envSource: Effect.Effect<CoreEnvironment, never, R>,
): ReturnType<typeof makeCollaborationHandlers<R>> &
  ReturnType<typeof makeIssuesPlanningHandlers<R>> &
  ReturnType<typeof makeWikiHandlers<R>> &
  ReturnType<typeof makeWorkspaceHandlers<R>> {
  const factory = makeDomainFactory(envSource)
  return {
    ...makeCollaborationHandlers(factory),
    ...makeIssuesPlanningHandlers(factory),
    ...makeWikiHandlers(factory),
    ...makeWorkspaceHandlers(factory),
  }
}
