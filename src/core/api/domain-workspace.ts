import { Effect } from 'effect'

import * as oauth from '#commands/oauth.ts'
import * as drafts from '#commands/wiki-drafts.ts'
import * as wikiLinks from '#commands/wiki-links.ts'
import { readWikiPage } from '#commands/wiki-page-read.ts'
import * as watchers from '#commands/wiki-watchers.ts'
import * as wiki from '#commands/wiki.ts'
import * as workspaces from '#commands/workspaces.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'

import { effectOperation, personalCredential } from './domain-bindings.ts'

export const wikiOperations = fieldsInOrder([
  effectOperation('apiListWikiPages', 'read', wiki.listWikiPages),
  effectOperation('apiSearchWiki', 'read', wiki.searchWiki),
  effectOperation('apiGetWikiPage', 'read', readWikiPage),
  effectOperation('apiGetWikiBacklinks', 'read', wiki.getWikiBacklinks),
  effectOperation('apiListBrokenWikiLinks', 'read', wikiLinks.listBrokenWikiLinks),
  effectOperation('apiBackfillWikiLinks', 'write', wikiLinks.backfillWikiLinks),
  effectOperation('apiPurgeExpiredWikiPages', 'write', wiki.purgeExpiredWikiPages),
  effectOperation('apiCreateWikiPage', 'write', wiki.createWikiPage),
  effectOperation('apiUpdateWikiPage', 'write', wiki.updateWikiPage),
  effectOperation('apiVerifyWikiPage', 'write', wiki.verifyWikiPage),
  effectOperation('apiListStaleWikiPages', 'read', wiki.listStaleWikiPages),
  effectOperation('apiPatchWikiPage', 'write', wiki.patchWikiPage),
  effectOperation('apiListWikiTemplates', 'read', wiki.listWikiTemplates),
  effectOperation('apiDeleteWikiPage', 'write', wiki.deleteWikiPage),
  effectOperation('apiUndeleteWikiPage', 'write', wiki.undeleteWikiPage),
  effectOperation('apiListWikiTrash', 'read', wiki.listWikiTrash),
  effectOperation('apiGetWikiTree', 'read', wiki.getWikiTree),
  effectOperation('apiListWikiRevisions', 'read', wiki.listWikiRevisions),
  effectOperation('apiGetWikiRevision', 'read', wiki.getWikiRevision),
  effectOperation('apiGetWikiRevisionDiff', 'read', wiki.getWikiRevisionDiff),
  effectOperation('apiGetWikiDraft', 'read', drafts.getWikiDraft),
  effectOperation('apiSaveWikiDraft', 'write', drafts.saveWikiDraft),
  effectOperation('apiDiscardWikiDraft', 'write', drafts.discardWikiDraft),
  effectOperation('apiWatchWikiPage', 'write', watchers.watchWikiPage),
  effectOperation('apiUnwatchWikiPage', 'write', watchers.unwatchWikiPage),
  effectOperation('apiListWikiWatches', 'read', watchers.listWikiWatches),
  effectOperation('apiListWikiNotifications', 'read', watchers.listWikiNotifications),
  effectOperation('apiMarkWikiNotificationsRead', 'write', watchers.markWikiNotificationsRead),
  effectOperation('apiListWikiChanges', 'read', watchers.listWikiChanges),
])

export const workspaceOperations = fieldsInOrder([
  effectOperation('apiGetWorkspaceWithMembers', 'read', workspaces.getWorkspaceWithMembers),
  effectOperation('apiUpdateWorkspace', 'write', workspaces.updateWorkspace),
  effectOperation('apiInviteMember', 'write', workspaces.inviteMember),
  effectOperation('apiRemoveMember', 'write', workspaces.removeMember),
  effectOperation('apiUpdateMemberRole', 'write', workspaces.updateMemberRole),
  effectOperation('apiListTokens', 'read', workspaces.listTokens),
  personalCredential('apiCreateToken', 'write', (_env, ctx, input: unknown) => workspaces.createToken(ctx, input)),
  personalCredential('apiRevokeToken', 'write', (_env, ctx, tokenId: string) => workspaces.revokeToken(ctx, tokenId)),
  personalCredential('apiListConnectorGrants', 'read', (env, ctx) =>
    Effect.promise(async () => import('#contracts/oauth-provider.ts')).pipe(
      Effect.flatMap(({ oauthApi }) => oauth.listConnectorGrants(oauthApi(env), ctx.userId, ctx.workspaceId)),
    ),
  ),
  personalCredential('apiRevokeConnectorGrant', 'write', (env, ctx, grantId: string) =>
    Effect.promise(async () => import('#contracts/oauth-provider.ts')).pipe(
      Effect.flatMap(({ oauthApi }) => oauth.revokeConnectorGrant(oauthApi(env), ctx, grantId)),
    ),
  ),
  effectOperation('apiDeleteWorkspace', 'write', workspaces.deleteWorkspace),
  effectOperation('apiGetWorkspaceMcpInfo', 'read', (...args: Parameters<typeof workspaces.getWorkspaceMcpInfo>) =>
    Effect.sync(() => workspaces.getWorkspaceMcpInfo(...args)),
  ),
  effectOperation('apiGetWorkspaceBrand', 'read', workspaces.getWorkspaceBrand),
  effectOperation('apiUpdateWorkspaceBrand', 'write', workspaces.updateWorkspaceBrand),
  effectOperation('apiDeleteWorkspaceLogo', 'write', workspaces.deleteWorkspaceLogo),
])
