'use client'

import { useState } from 'react'
import type { JSX } from 'react'

import { hasSingleItem } from '#contracts/item-count.ts'
import { asyncEventHandler } from '@/async-event-handler.ts'
import { unwrapResult } from '@/client/functions.ts'

import { revokeToken } from './actions.ts'
import { useTokenCreation } from './token-create-control.tsx'
import type { RevokeState } from './token-revoke-control.tsx'
import { TokenTable } from './token-table.tsx'
import type { Token } from './types.ts'

const useTokenRevocation = (workspaceSlug: string): RevokeState => {
  const [revokeId, setRevokeId] = useState<string>()
  const [revoking, setRevoking] = useState(false)
  const [revokeError, setRevokeError] = useState<string>()
  const revoke = async function revoke(id: string): Promise<void> {
    if (revoking) {
      return
    }
    setRevoking(true)
    setRevokeError(undefined)
    try {
      unwrapResult(await revokeToken({ workspaceSlug, tokenId: id }))
      setRevokeId(undefined)
    } catch (currentError) {
      setRevoking(false)
      setRevokeError(String(currentError))
      return
    }
    setRevoking(false)
  }
  return {
    id: revokeId,
    busy: revoking,
    error: revokeError,
    select: (id) => {
      setRevokeId(id)
      setRevokeError(undefined)
    },
    cancel: () => {
      setRevokeId(undefined)
    },
    confirm: asyncEventHandler(revoke),
  }
}

/**
 * The one-time secret is client-only mutation state. The token list always comes from SSR.
 *
 * @param {{ workspaceSlug: string; initialTokens: Token[]; mcpUrl: string | null; mcpCommandTemplate?: string | null }} props The workspace, server-supplied token list, and optional MCP command template.
 * @returns {JSX.Element} The token list and controls for creating and revoking tokens.
 */
export const TokenManager = ({
  workspaceSlug,
  initialTokens: tokens,
  mcpCommandTemplate = null,
}: {
  workspaceSlug: string
  initialTokens: Token[]
  mcpUrl: string | null
  mcpCommandTemplate?: string | null
}): JSX.Element => {
  const state = useTokenRevocation(workspaceSlug)
  const { createButton, createPanel } = useTokenCreation(workspaceSlug, mcpCommandTemplate)
  return (
    <div>
      <div className='flex justify-between items-center mb-5'>
        <p className='m-0 text-sm text-text-muted'>
          {tokens.length} token{hasSingleItem(tokens) ? '' : 's'}
        </p>
        {createButton}
      </div>
      {createPanel}
      <TokenTable tokens={tokens} state={state} />
    </div>
  )
}
