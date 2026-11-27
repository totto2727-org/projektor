'use client'

import { String, Predicate } from 'effect'
import { useState } from 'react'
import type { JSX } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { asyncEventHandler } from '@/async-event-handler.ts'
import { Button } from '@/components/ui/button.tsx'

const URL_CODE =
  'flex-1 font-mono text-[0.8rem] px-2 py-[0.375rem] bg-bg border border-border rounded text-text-base break-all'
export const ConnectAgentGuide = ({
  workspaceSlug,
  mcpUrl,
}: {
  workspaceSlug: string
  mcpUrl: string | null
}): JSX.Element => {
  const [message, setMessage] = useState<string>()
  const copy = async function copy(): Promise<void> {
    if (Predicate.isNullish(mcpUrl) || String.isEmpty(mcpUrl)) {
      return
    }
    try {
      await navigator.clipboard.writeText(mcpUrl)
      setMessage('Copied to clipboard.')
    } catch {
      setMessage('Clipboard unavailable. Select and copy the URL manually.')
    }
  }
  return (
    <div className='mb-6 px-5 py-4 bg-surface border border-border rounded-lg'>
      <h3 className='m-0 mb-3 text-base font-semibold text-text-base'>Connect Claude Code</h3>
      <ol className='m-0 mb-3 pl-5 text-sm text-text-base [&>li]:mb-1.5'>
        <li>In Claude, go to Settings → Connectors and click &quot;Add custom connector.&quot;</li>
        <li>
          Paste this server URL
          {Predicate.isNotNullish(mcpUrl) && String.isNonEmpty(mcpUrl) ? '' : ' (unavailable)'}, leave request headers
          empty, and click Add.
        </li>
        <li>Sign in when prompted, then approve the consent screen.</li>
      </ol>
      {Predicate.isNotNullish(mcpUrl) && String.isNonEmpty(mcpUrl) ? (
        <div className='flex items-center gap-2'>
          <code className={URL_CODE}>{mcpUrl}</code>
          <Button variant='outline' size='sm' onClick={asyncEventHandler(copy)}>
            Copy
          </Button>
        </div>
      ) : (
        <output className='block text-sm text-text-muted'>MCP URL unavailable for {workspaceSlug}.</output>
      )}
      {isNonEmptyText(message) && <output className='block text-xs text-text-muted'>{message}</output>}
      <p className='m-0 mt-3 text-xs text-text-muted'>
        What you can see and do is automatically scoped to your workspace role and group access. No token or admin step
        needed.
      </p>
    </div>
  )
}
