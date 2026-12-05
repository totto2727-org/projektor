import type { JSX } from 'react'

import type { ConnectorGrant, Token } from './types.ts'
import { ConnectAgentGuide, ConnectorManager, TokenManager } from './widgets.tsx'

export const TokenSettings = ({
  workspaceSlug,
  initialTokens,
  initialGrants,
  mcpUrl,
  mcpCommandTemplate,
  tokensDenied,
  connectorsDenied,
}: {
  workspaceSlug: string
  initialTokens: Token[]
  initialGrants: ConnectorGrant[]
  mcpUrl: string | null
  mcpCommandTemplate: string | null
  tokensDenied: boolean
  connectorsDenied: boolean
}): JSX.Element => (
  <div>
    <header className='mb-6'>
      <h1 className='m-0 mb-1 text-2xl font-bold text-text-base'>Connect Claude Code</h1>
      <p className='m-0 text-sm text-text-muted'>
        Any workspace member can connect their own agent, access is automatically scoped to your role and group grants.
      </p>
    </header>
    <ConnectAgentGuide workspaceSlug={workspaceSlug} mcpUrl={mcpUrl} />
    <header className='mt-10 mb-6'>
      <h2 className='m-0 mb-1 text-xl font-bold text-text-base'>Connected applications</h2>
      <p className='m-0 text-sm text-text-muted'>
        Applications you have authorized to reach this workspace on your behalf. Yours only, other members manage their
        own.
      </p>
    </header>
    {connectorsDenied ? (
      <div className='p-4 bg-surface border border-border rounded-md text-text-muted'>
        <strong>Signed-in members only.</strong> Connectors are personal credentials, so the shared read-only demo
        viewer has none to show.
      </div>
    ) : (
      <ConnectorManager workspaceSlug={workspaceSlug} initialGrants={initialGrants} />
    )}
    <header className='mt-10 mb-6'>
      <h2 className='m-0 mb-1 text-xl font-bold text-text-base'>API tokens, admins only</h2>
      <p className='m-0 text-sm text-text-muted'>
        Shared workspace tokens for agents and scripts that can&apos;t use the connector sign-in flow above.
      </p>
    </header>
    {tokensDenied ? (
      <div className='p-4 bg-surface border border-border rounded-md text-text-muted'>
        <strong>Access denied.</strong> Only workspace owners and admins can manage API tokens.
      </div>
    ) : (
      <TokenManager
        workspaceSlug={workspaceSlug}
        initialTokens={initialTokens}
        mcpUrl={mcpUrl}
        mcpCommandTemplate={mcpCommandTemplate}
      />
    )}
  </div>
)
