'use client'

import { useCallback, useState } from 'react'
import type { JSX } from 'react'

import { hasSingleItem } from '#contracts/item-count.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { asyncEventHandler } from '@/async-event-handler.ts'
import { unwrapResult } from '@/client/functions.ts'
import { Button } from '@/components/ui/button.tsx'
import { formatTimestampDate } from '@/features/timestamp.ts'

import { disconnectConnector } from './actions.ts'
import type { ConnectorGrant } from './types.ts'

const TD = 'px-3 py-2 border-b border-border align-middle [tr:last-child_&]:border-b-0'
const TD_MUTED = `${TD} font-mono text-[0.8rem] text-text-muted`
const TH = 'text-left px-3 py-2 border-b-2 border-border font-semibold text-text-base whitespace-nowrap'
const date = formatTimestampDate
const formatConnectorScopes = function formatConnectorScopes(scopes: string[]): string {
  if (scopes.some((scope) => scope.endsWith(':write'))) {
    return 'Read + Write'
  }
  if (scopes.some((scope) => scope.endsWith(':read'))) {
    return 'Read-only'
  }
  return scopes.join(', ') || '–'
}
interface RevokeState {
  id: string | undefined
  busy: boolean
  error: string | undefined
  select: (id: string) => void
  cancel: () => void
  confirm: (id: string) => void
}
const RevokeControl = ({ id, state }: { id: string; state: RevokeState }): JSX.Element => {
  const { cancel: handleCancel, confirm, select } = state
  const handleConfirm = useCallback(() => {
    confirm(id)
  }, [confirm, id])
  const handleSelect = useCallback(() => {
    select(id)
  }, [select, id])
  if (state.id === id) {
    return (
      <span className='inline-flex gap-[0.375rem] items-center flex-wrap'>
        <span className='text-[0.8rem] text-text-muted'>Disconnect?</span>
        <Button variant='danger' size='sm' disabled={state.busy} onClick={handleConfirm}>
          {state.busy ? '…' : 'Yes'}
        </Button>
        <Button variant='outline' size='sm' disabled={state.busy} onClick={handleCancel}>
          No
        </Button>
        {isNonEmptyText(state.error) && (
          <span role='alert' className='text-danger-text text-xs'>
            {state.error}
          </span>
        )}
      </span>
    )
  }
  return (
    <Button
      variant='outline'
      size='sm'
      // oxlint-disable-next-line react/forbid-component-props -- Mark connector disconnection as a destructive action.
      className='text-danger-text border-danger-border'
      disabled={state.busy}
      onClick={handleSelect}
    >
      Disconnect
    </Button>
  )
}
const renderGrantTableHeading = (): JSX.Element => (
  <thead>
    <tr>
      <th className={TH}>Application</th>
      <th className={TH}>Access</th>
      <th className={TH}>Connected</th>
      <th className={TH}>Expires</th>
      <th className={TH} scope='col'>
        Actions
      </th>
    </tr>
  </thead>
)

const renderGrantRow = (grant: ConnectorGrant, state: RevokeState): JSX.Element => (
  <tr key={grant.id}>
    <td className={`${TD} text-text-base font-medium`}>{grant.client}</td>
    <td className={TD_MUTED}>{formatConnectorScopes(grant.scopes)}</td>
    <td className={TD_MUTED}>{date(grant.grantedAt)}</td>
    <td className={TD_MUTED}>{date(grant.expiresAt)}</td>
    <td className={`${TD} whitespace-nowrap`}>
      <RevokeControl id={grant.id} state={state} />
    </td>
  </tr>
)

const renderGrantCard = (grant: ConnectorGrant, state: RevokeState): JSX.Element => (
  <div key={grant.id} className='py-3 px-4 border border-border rounded-md bg-surface'>
    <div className='text-[0.9rem] text-text-base font-medium mb-2'>{grant.client}</div>
    <dl className='grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-[0.8rem] text-text-muted mb-3'>
      <dt className='font-semibold'>Access</dt>
      <dd className='m-0'>{formatConnectorScopes(grant.scopes)}</dd>
      <dt className='font-semibold'>Connected</dt>
      <dd className='m-0'>{date(grant.grantedAt)}</dd>
      <dt className='font-semibold'>Expires</dt>
      <dd className='m-0'>{date(grant.expiresAt)}</dd>
    </dl>
    <RevokeControl id={grant.id} state={state} />
  </div>
)

const renderGrantTableBody = (grants: ConnectorGrant[], state: RevokeState): JSX.Element => (
  <tbody>{grants.map((grant) => renderGrantRow(grant, state))}</tbody>
)

export const ConnectorManager = ({
  workspaceSlug,
  initialGrants: grants,
}: {
  workspaceSlug: string
  initialGrants: ConnectorGrant[]
}): JSX.Element => {
  const [revokeId, setRevokeId] = useState<string>()
  const [revoking, setRevoking] = useState(false)
  const [error, setError] = useState<string>()
  const revoke = async function revoke(id: string): Promise<void> {
    if (revoking) {
      return
    }
    setRevoking(true)
    setError(undefined)
    try {
      unwrapResult(await disconnectConnector({ workspaceSlug, connectorId: id }))
      setRevokeId(undefined)
    } catch (currentError) {
      setRevoking(false)
      setError(String(currentError))
      return
    }
    setRevoking(false)
  }
  const state: RevokeState = {
    id: revokeId,
    busy: revoking,
    error,
    select: (id) => {
      setRevokeId(id)
      setError(undefined)
    },
    cancel: () => {
      setRevokeId(undefined)
    },
    confirm: asyncEventHandler(revoke),
  }
  if (!grants.length) {
    return (
      <div className='p-8 text-center text-text-muted bg-surface rounded-lg border border-border'>
        <p className='m-0 mb-2'>No connected applications.</p>
        <p className='m-0 text-sm'>
          Add this workspace as a connector in Claude to authorize one. It will appear here, and you can withdraw it at
          any time.
        </p>
      </div>
    )
  }

  return (
    <div>
      <p className='m-0 mb-5 text-sm text-text-muted'>
        {grants.length} connected application{hasSingleItem(grants) ? '' : 's'}
      </p>
      <div className='overflow-x-auto max-sm:hidden'>
        <table className='w-full border-collapse text-[0.9rem]'>
          {renderGrantTableHeading()}
          {renderGrantTableBody(grants, state)}
        </table>
      </div>
      <div className='hidden max-sm:flex max-sm:flex-col max-sm:gap-3'>
        {grants.map((grant) => renderGrantCard(grant, state))}
      </div>
    </div>
  )
}
