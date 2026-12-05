import { Effect, Schema } from 'effect'
import type { JSX } from 'react'

import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN } from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import {
  ConnectorsSchema,
  McpInfoSchema,
  SettingsGroupsSchema,
  SettingsTokensSchema,
} from '#contracts/web-schemas/settings.ts'
import type { RequestScope, WorkspaceMembership } from '#core/web/scope.ts'
import { browserRequest, coreResult } from '@/core.ts'
import { RequestServices } from '@/request.ts'
import type { PageFailure } from '@/request.ts'
import { runBrowserCommand } from '@/server/browser-command.ts'
import { requireDataWorkspace } from '@/server/data-context.ts'
import { ScopeError } from '@/server/errors.ts'

import { GroupViewSchema } from './input-schemas.ts'
import { TokenSettings } from './token-settings.tsx'
import { ConnectAgentGuide, ConnectorManager, GroupManager } from './widgets.tsx'

type SettingsView = Effect.Effect<JSX.Element, PageFailure, RequestServices>

const decodeGroupView = Schema.decodeEffect(Schema.String.pipe(Schema.decodeTo(GroupViewSchema)))

const choose = (scope: RequestScope): WorkspaceMembership | undefined =>
  scope.selection.kind === 'workspace' || scope.selection.kind === 'project' ? scope.selection.workspace : undefined
const forbidden = (error: { status: number }): boolean => error.status === HTTP_FORBIDDEN
const selected = function selected(scope: RequestScope): Effect.Effect<WorkspaceMembership, ScopeError> {
  return Effect.try({
    catch: (cause) =>
      cause instanceof ScopeError ? cause : new ScopeError(HTTP_FORBIDDEN, 'Select an accessible workspace.'),
    try: () => requireDataWorkspace(scope),
  })
}
export const renderGroups = function renderGroups(scope: RequestScope, url: URL): SettingsView {
  return Effect.gen(function* () {
    const workspace = choose(scope)
    if (!workspace) {
      return <p className='text-text-muted'>Select a workspace to manage groups.</p>
    }
    yield* selected(scope)
    const view = yield* decodeGroupView(url.searchParams.get('view') ?? 'groups').pipe(
      Effect.mapError(() => new ScopeError(HTTP_BAD_REQUEST, 'Invalid groups view.')),
    )
    const services = yield* RequestServices
    const data = yield* coreResult(
      SettingsGroupsSchema,
      services.core.webSettingsGroups(browserRequest(services.request), workspace.id),
    )
    return (
      <GroupManager
        key={workspace.slug}
        workspaceSlug={workspace.slug}
        view={data.role === 'owner' || data.role === 'admin' ? view : 'groups'}
        // oxlint-disable-next-line react-perf/jsx-no-new-object-as-prop -- The seed projects this request's group members and grants into the client DTO.
        initialData={{
          ...data,
          details: data.details.map(({ id, name, description, members, grants }) => ({
            id,
            name,
            description,
            members,
            grants,
            memberCount: members.length,
            grantCount: grants.length,
          })),
        }}
      />
    )
  }).pipe(
    Effect.catchIf(forbidden, () =>
      Effect.succeed(
        <div className='border border-border rounded-lg bg-surface p-4 mb-4'>
          Only workspace owners and admins can manage groups.
        </div>,
      ),
    ),
  )
}
export const renderTokens = function renderTokens(scope: RequestScope, _url: URL): SettingsView {
  return Effect.gen(function* () {
    const workspace = choose(scope)
    if (!workspace) {
      return <p className='text-text-muted'>Select a workspace to manage tokens.</p>
    }
    yield* selected(scope)
    const data = yield* runBrowserCommand({ scope, workspaceSlug: workspace.slug }, (client) =>
      coreResult(SettingsTokensSchema, client.core.webSettingsTokens(client.proof)),
    )
    const { info } = data
    const template =
      info?.mcpAddCommandTemplate ??
      (isNonEmptyText(info?.mcpUrl)
        ? [
            `claude mcp add --transport http \\`,
            `  --header "Authorization: Bearer {{TOKEN}}" \\`,
            `  --header "X-Workspace-Slug: ${workspace.slug}" \\`,
            `  projektor "${info.mcpUrl}"`,
          ].join('\n')
        : undefined)
    return (
      <TokenSettings
        key={workspace.slug}
        workspaceSlug={workspace.slug}
        initialTokens={data.tokens}
        initialGrants={data.grants}
        mcpUrl={info && info.mcpUrl}
        // oxlint-disable-next-line unicorn/no-null -- TokenSettings hydration includes a nullable command template when MCP configuration is unavailable.
        mcpCommandTemplate={template ?? null}
        tokensDenied={data.tokensDenied}
        connectorsDenied={data.connectorsDenied}
      />
    )
  }).pipe(
    Effect.catchIf(forbidden, () =>
      Effect.succeed(
        <div className='p-4 bg-surface border border-border rounded-md text-text-muted'>
          <strong>Access denied.</strong> Only workspace owners and admins can manage API tokens.
        </div>,
      ),
    ),
  )
}
export const renderConnectAgent = function renderConnectAgent(
  scope: RequestScope,
  _url: URL,
): Effect.Effect<JSX.Element, never, RequestServices> {
  return Effect.gen(function* () {
    const workspace = choose(scope)
    if (!workspace) {
      return <p className='text-text-muted'>Select a workspace to connect an agent.</p>
    }
    const mcpUrl = yield* runBrowserCommand({ scope, workspaceSlug: workspace.slug }, (client) =>
      coreResult(McpInfoSchema, client.core.webSettingsMcp(client.proof)),
    ).pipe(
      Effect.map((info) => info.mcpUrl),
      Effect.catch(() => Effect.void),
    )
    // oxlint-disable-next-line unicorn/no-null -- ConnectAgentGuide hydration includes the nullable MCP URL on lookup failure.
    return <ConnectAgentGuide key={workspace.slug} workspaceSlug={workspace.slug} mcpUrl={mcpUrl ?? null} />
  })
}
export const renderConnectors = function renderConnectors(scope: RequestScope, _url: URL): SettingsView {
  return Effect.gen(function* () {
    const workspace = choose(scope)
    if (!workspace) {
      return <p className='text-text-muted'>Select a workspace to manage connectors.</p>
    }
    const grants = yield* runBrowserCommand({ scope, workspaceSlug: workspace.slug }, (client) =>
      coreResult(ConnectorsSchema, client.core.webSettingsConnectors(client.proof)),
    )
    return <ConnectorManager key={workspace.slug} workspaceSlug={workspace.slug} initialGrants={grants} />
  }).pipe(
    Effect.catchIf(forbidden, () =>
      Effect.succeed(
        <div className='p-4 bg-surface border border-border rounded-md text-text-muted'>
          <strong>Signed-in members only.</strong> Connectors are personal credentials, so the shared read-only demo
          viewer has none to show.
        </div>,
      ),
    ),
  )
}
