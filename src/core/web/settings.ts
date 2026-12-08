import { and, eq } from 'drizzle-orm'
import { Array, Predicate, Effect } from 'effect'
import type { Schema, Types } from 'effect'

import * as groups from '#commands/groups.ts'
import { listConnectorGrants, revokeConnectorGrant } from '#commands/oauth.ts'
import type { ServiceCtx } from '#commands/types.ts'
import * as workspaces from '#commands/workspaces.ts'
import { isInteractiveBrowserSession } from '#contracts/api-auth.ts'
import type { ApiError, ScopeError } from '#contracts/errors.ts'
import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import type { CorePlatformServices } from '#contracts/runtime-platform.ts'
import {
  CreatedGroupSchema,
  NewTokenSchema,
  SettingsGroupsSchema,
  SettingsOkSchema,
  SettingsTokensSchema,
} from '#contracts/web-schemas/settings.ts'
import type { CorePublicError, CoreReply } from '#core/contract.ts'
import { coreFailure, coreReply } from '#core/contract.ts'
import { publicDomainFailure } from '#core/domain-errors.ts'
import type { CoreEnvironment } from '#core/environment.ts'
import { schema } from '#db'
import { apiOrigin } from '#deployment'
import type { BrowserAuthServices } from '#services/authentication.ts'
import type { DataQueryError } from '#services/errors.ts'
import * as groupQueries from '#services/groups.ts'
import { listProjects } from '#services/projects.ts'
import { listWorkspaceMembers, listWorkspaceTokenMetadata } from '#services/workspaces.ts'

import { loadBrowserScope, publicWebFailure } from './authentication.ts'
import { decodeBrowserCommand } from './command-contract.ts'
import type { BrowserCommand } from './command-contract.ts'
import { browserCommand, browserEffectCommand } from './command.ts'
import { checkedPageRead, requireDataWorkspace, visibleProjectPredicate } from './data-context.ts'
import { webRead } from './issue-operations.ts'
import type { WebRequest, WorkspaceMembership } from './scope.ts'

type SettingsCommand<R, Args extends unknown[] = []> = (
  proof: BrowserCommand,
  ...args: Args
) => CoreReply<R | CorePlatformServices>
interface GroupGrantTarget {
  groupId: string
  projectId: string
}
interface SetGroupGrantInput extends GroupGrantTarget {
  role: 'viewer' | 'member' | 'admin'
}

interface SettingsHandlers<R> {
  webSettingsGroups: (request: WebRequest, workspaceId: string) => CoreReply<R | CorePlatformServices>
  webSettingsTokens: SettingsCommand<R>
  webCreateGroup: SettingsCommand<R, [input: unknown]>
  webUpdateGroup: SettingsCommand<R, [groupId: string, input: unknown]>
  webDeleteGroup: SettingsCommand<R, [groupId: string]>
  webAddGroupMember: SettingsCommand<R, [groupId: string, input: unknown]>
  webRemoveGroupMember: SettingsCommand<R, [groupId: string, userId: string]>
  webSetGroupGrant: SettingsCommand<R, [input: SetGroupGrantInput]>
  webRemoveGroupGrant: SettingsCommand<R, [groupId: string, projectId: string]>
  webCreateToken: SettingsCommand<R, [input: unknown]>
  webRevokeToken: SettingsCommand<R, [tokenId: string]>
  webDisconnectConnector: SettingsCommand<R, [connectorId: string]>
}

const admin = (role: string | undefined): boolean => role === 'owner' || role === 'admin'
interface SettingsReadContext {
  ctx: ServiceCtx
  workspace: WorkspaceMembership
  scope: Effect.Success<ReturnType<typeof loadBrowserScope>>
}

const readContext = function readContext(
  env: CoreEnvironment,
  proof: BrowserCommand,
): Effect.Effect<SettingsReadContext, unknown, CorePlatformServices> {
  return Effect.gen(function* () {
    const input = yield* decodeBrowserCommand(proof).pipe(
      Effect.mapError(() => coreFailure(HTTP_BAD_REQUEST, 'Invalid browser request.')),
    )
    const scope = yield* loadBrowserScope(env, input.request, {
      workspaceHint: input.workspaceSlug,
      projectHint: '',
      requireWorkspace: true,
    })
    const workspace = yield* checkedPageRead(() => requireDataWorkspace(scope))
    const { auth } = scope
    if (!isInteractiveBrowserSession(auth)) {
      return yield* coreFailure(HTTP_FORBIDDEN, 'An interactive browser session is required.')
    }
    const ctx: ServiceCtx = {
      db: env.DB,
      kv: env.KV,
      r2: env.R2,
      workspaceId: workspace.id,
      userId: scope.user.id,
      role: workspace.role,
      authKind: 'human',
      auth,
      workspaceHub: env.WORKSPACE_HUB,
    }
    return fieldsInOrder([
      ['ctx', ctx],
      ['workspace', workspace],
      ['scope', scope],
    ])
  })
}
const authorizeGrantProject = function authorizeGrantProject(
  { ctx, scope }: SettingsReadContext,
  projectId: string,
): Effect.Effect<void, ScopeError | ApiError | DataQueryError | CorePublicError> {
  return Effect.gen(function* () {
    const visibility = yield* checkedPageRead(() =>
      and(visibleProjectPredicate(scope, ctx.workspaceId, schema.projects.id), eq(schema.projects.id, projectId)),
    )
    const projects = yield* listProjects(ctx.db, ctx.workspaceId, { includeArchived: true, visibility })
    if (Array.isArrayEmpty(projects)) {
      yield* coreFailure(HTTP_NOT_FOUND, 'Project not found in the selected workspace.')
    }
  })
}
const makeSettingsGroupsHandler = function makeSettingsGroupsHandler<R>(
  envSource: Effect.Effect<CoreEnvironment, never, R>,
): SettingsHandlers<R>['webSettingsGroups'] {
  return (request, workspaceId) =>
    Effect.flatMap(envSource, (env) =>
      coreReply(
        'webSettingsGroups',
        SettingsGroupsSchema,
        webRead(env, { request, workspaceId }, (scope) =>
          Effect.gen(function* () {
            const workspace = yield* checkedPageRead(() => requireDataWorkspace(scope, workspaceId))
            const isAdmin = admin(workspace.role)
            const [rows, members] = yield* Effect.all(
              [
                groupQueries.listGroups(env.DB, workspaceId, isAdmin ? undefined : scope.user.id),
                listWorkspaceMembers(env.DB, workspaceId),
              ],
              { concurrency: 2 },
            )
            const [memberGroups, details] = isAdmin
              ? yield* Effect.all(
                  [
                    groupQueries.listMemberGroups(env.DB, workspaceId),
                    Effect.all(
                      rows.map((group) =>
                        Effect.gen(function* () {
                          const [groupMembers, grants] = yield* Effect.all(
                            [
                              groupQueries.listGroupMembers(env.DB, workspaceId, group.id),
                              groupQueries.listGroupGrants(env.DB, workspaceId, group.id),
                            ],
                            { concurrency: 2 },
                          )
                          return { ...group, members: groupMembers, grants }
                        }),
                      ),
                      { concurrency: 4 },
                    ),
                  ],
                  { concurrency: 2 },
                )
              : [[], []]
            return {
              groups: rows,
              details,
              members: members.map(({ id, email, name, role }) => ({ id, email, name, role })),
              memberGroups,
              projects: scope.projects.filter(
                (project) => project.workspace_id === workspaceId && project.workspace_slug === workspace.slug,
              ),
              role: workspace.role,
            }
          }),
        ),
      ),
    )
}

const makeSettingsReadHandlers = function makeSettingsReadHandlers<R>(
  envSource: Effect.Effect<CoreEnvironment, never, R>,
): Pick<SettingsHandlers<R>, 'webSettingsGroups' | 'webSettingsTokens'> {
  return {
    webSettingsGroups: makeSettingsGroupsHandler(envSource),
    webSettingsTokens: (proof: BrowserCommand): CoreReply<R | CorePlatformServices> =>
      Effect.flatMap(envSource, (env) =>
        coreReply(
          'webSettingsTokens',
          SettingsTokensSchema,
          Effect.gen(function* () {
            const { ctx, workspace } = yield* readContext(env, proof)
            const tokens = admin(ctx.role) ? yield* listWorkspaceTokenMetadata(env.DB, ctx.workspaceId) : []
            const grants = yield* Effect.tryPromise({
              catch: publicDomainFailure,
              try: async () => {
                const provider = await import('#services/oauth-provider.ts')
                return listConnectorGrants(provider.oauthApi(env), ctx.userId, ctx.workspaceId)
              },
            })
            return {
              tokens,
              tokensDenied: !admin(ctx.role),
              grants,
              mcpUrl: workspaces.workspaceMcpUrl(apiOrigin, workspace.id),
            }
          }).pipe(Effect.mapError(publicWebFailure)),
        ),
      ),
  }
}

const makeSettingsMutationHandlers = function makeSettingsMutationHandlers<R>(
  envSource: Effect.Effect<CoreEnvironment, never, R>,
): Omit<SettingsHandlers<R>, 'webSettingsGroups' | 'webSettingsTokens'> {
  const mutation = function mutation<S extends Schema.Top, A>(
    { name, codec }: { name: string; codec: S },
    proof: BrowserCommand,
    operation: (ctx: ServiceCtx, env: CoreEnvironment) => Promise<A>,
  ): CoreReply<R | BrowserAuthServices, S> {
    return Effect.flatMap(envSource, (env) =>
      coreReply(
        name,
        codec,
        browserCommand(env, proof, async (ctx) => operation(ctx, env)),
      ),
    )
  }
  const grant = function grant(
    name: string,
    proof: BrowserCommand,
    { groupId, projectId, role }: GroupGrantTarget & Partial<Pick<SetGroupGrantInput, 'role'>>,
  ): Effect.Effect<string, never, R | CorePlatformServices> {
    return Effect.flatMap(envSource, (env) =>
      coreReply(
        name,
        SettingsOkSchema,
        Effect.gen(function* () {
          const context = yield* readContext(env, proof)
          yield* authorizeGrantProject(context, projectId)
          return yield* browserCommand(env, proof, async (ctx) =>
            Predicate.isNullish(role)
              ? groups.removeGroupGrant(ctx, groupId, projectId)
              : groups.setGroupGrant(ctx, groupId, { projectId, role }),
          )
        }).pipe(Effect.mapError(publicWebFailure)),
      ),
    )
  }
  return {
    webCreateGroup: (proof: BrowserCommand, input: unknown): CoreReply<R | CorePlatformServices> =>
      Effect.flatMap(envSource, (env) =>
        coreReply(
          'webCreateGroup',
          CreatedGroupSchema,
          browserEffectCommand(env, proof, (ctx) => groups.createGroup(ctx, input)),
        ),
      ),
    webUpdateGroup: (proof: BrowserCommand, groupId: string, input: unknown): CoreReply<R | CorePlatformServices> =>
      mutation({ name: 'webUpdateGroup', codec: SettingsOkSchema }, proof, async (ctx) =>
        groups.updateGroup(ctx, groupId, input),
      ),
    webDeleteGroup: (proof: BrowserCommand, groupId: string): CoreReply<R | CorePlatformServices> =>
      mutation({ name: 'webDeleteGroup', codec: SettingsOkSchema }, proof, async (ctx) =>
        groups.deleteGroup(ctx, groupId),
      ),
    webAddGroupMember: (proof: BrowserCommand, groupId: string, input: unknown): CoreReply<R | CorePlatformServices> =>
      mutation({ name: 'webAddGroupMember', codec: SettingsOkSchema }, proof, async (ctx) =>
        groups.addGroupMember(ctx, groupId, input),
      ),
    webRemoveGroupMember: (
      proof: BrowserCommand,
      groupId: string,
      userId: string,
    ): CoreReply<R | CorePlatformServices> =>
      mutation({ name: 'webRemoveGroupMember', codec: SettingsOkSchema }, proof, async (ctx) =>
        groups.removeGroupMember(ctx, groupId, userId),
      ),
    webSetGroupGrant: (proof, input) => grant('webSetGroupGrant', proof, input),
    webRemoveGroupGrant: (
      proof: BrowserCommand,
      groupId: string,
      projectId: string,
    ): CoreReply<R | CorePlatformServices> => grant('webRemoveGroupGrant', proof, { groupId, projectId }),
    webCreateToken: (proof: BrowserCommand, input: unknown): CoreReply<R | CorePlatformServices> =>
      Effect.flatMap(envSource, (env) =>
        coreReply(
          'webCreateToken',
          NewTokenSchema,
          browserEffectCommand(env, proof, (ctx) => workspaces.createToken(ctx, input)),
        ),
      ),
    webRevokeToken: (proof: BrowserCommand, tokenId: string): CoreReply<R | CorePlatformServices> =>
      Effect.flatMap(envSource, (env) =>
        coreReply(
          'webRevokeToken',
          SettingsOkSchema,
          browserEffectCommand(env, proof, (ctx) => workspaces.revokeToken(ctx, tokenId)),
        ),
      ),
    webDisconnectConnector: (proof: BrowserCommand, connectorId: string): CoreReply<R | CorePlatformServices> =>
      mutation({ name: 'webDisconnectConnector', codec: SettingsOkSchema }, proof, async (ctx, env) => {
        const provider = await import('#services/oauth-provider.ts')
        return revokeConnectorGrant(provider.oauthApi(env), ctx, connectorId)
      }),
  }
}

export const makeSettingsHandlers = <R>(
  envSource: Effect.Effect<CoreEnvironment, never, R>,
): Types.Simplify<SettingsHandlers<R>> => ({
  ...makeSettingsReadHandlers(envSource),
  ...makeSettingsMutationHandlers(envSource),
})
