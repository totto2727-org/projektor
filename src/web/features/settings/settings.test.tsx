// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Iterable } from 'effect'
import { assert, afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

import { FunctionError } from '@/client/functions.ts'

import type * as Actions from './actions.ts'
import { ConnectAgentGuide } from './connect-agent-guide.tsx'
import { ConnectorManager } from './connector-manager.tsx'
import { GroupManager } from './group-manager.tsx'
import { TokenManager } from './token-manager.tsx'
import type { ConnectorGrant, GroupData, Token } from './types.ts'

const request = vi.hoisted(() => vi.fn<(operation: string, input: unknown) => void>())
const nativeSubmitted = vi.hoisted(() => vi.fn<(operation: string, previous: unknown, data: FormData) => void>())
const mutation = vi.hoisted(() => vi.fn<() => ReturnType<typeof Actions.disconnectConnector>>())
const creation = vi.hoisted(() => vi.fn<() => ReturnType<typeof Actions.createGroup>>())
const tokenCreation = vi.hoisted(() => vi.fn<() => ReturnType<typeof Actions.createToken>>())
const submitForm = vi.hoisted(
  () =>
    <Output,>(operation: string, result: () => Promise<Output>, command = operation) =>
    async (previous: unknown, data: FormData): Promise<Output> => {
      nativeSubmitted(operation, previous, data)
      request(command, Object.fromEntries(data))
      return result()
    },
)
vi.mock(import('./actions.ts'), () => {
  const submitMutation =
    (operation: string) =>
    async (input: unknown): ReturnType<typeof Actions.disconnectConnector> => {
      request(operation, input)
      return mutation()
    }
  return {
    addGroupMember: vi.fn<typeof Actions.addGroupMember>().mockImplementation(submitForm('addMember', mutation)),
    createGroup: vi.fn<typeof Actions.createGroup>().mockImplementation(submitForm('createGroup', creation)),
    createGroupGrant: vi
      .fn<typeof Actions.createGroupGrant>()
      .mockImplementation(submitForm('createGrant', mutation, 'setGrant')),
    createToken: vi.fn<typeof Actions.createToken>().mockImplementation(submitForm('createToken', tokenCreation)),
    deleteGroup: vi.fn<typeof Actions.deleteGroup>().mockImplementation(submitMutation('deleteGroup')),
    describeGroup: vi.fn<typeof Actions.describeGroup>().mockImplementation(submitForm('describeGroup', mutation)),
    disconnectConnector: vi.fn<typeof Actions.disconnectConnector>().mockImplementation(submitMutation('disconnect')),
    removeGroupGrant: vi.fn<typeof Actions.removeGroupGrant>().mockImplementation(submitMutation('removeGrant')),
    removeGroupMember: vi.fn<typeof Actions.removeGroupMember>().mockImplementation(submitMutation('removeMember')),
    renameGroup: vi.fn<typeof Actions.renameGroup>().mockImplementation(submitForm('renameGroup', mutation)),
    revokeToken: vi.fn<typeof Actions.revokeToken>().mockImplementation(submitMutation('revokeToken')),
    setGroupGrant: vi.fn<typeof Actions.setGroupGrant>().mockImplementation(submitMutation('setGrant')),
  }
})
const groupData = (): GroupData => ({
  details: [
    {
      description: 'Original',
      grantCount: 1,
      grants: [{ projectId: 'p1', projectKey: 'ONE', projectName: 'Project One', role: 'viewer' }],
      id: 'g1',
      memberCount: 1,
      members: [{ email: 'alice@example.test', name: 'Alice', userId: 'u1' }],
      name: 'Team',
    },
  ],
  groups: [{ description: 'Original', grantCount: 1, id: 'g1', memberCount: 1, name: 'Team' }],
  memberGroups: [{ groups: [{ id: 'g1', name: 'Team' }], userId: 'u1' }],
  members: [
    { email: 'alice@example.test', id: 'u1', name: 'Alice', role: 'member' },
    { email: 'bob@example.test', id: 'u2', name: 'Bob', role: 'member' },
    { email: 'admin@example.test', id: 'admin', name: 'Admin', role: 'admin' },
  ],
  projects: [
    { id: 'p1', key: 'ONE', name: 'Project One', workspace_slug: 'alpha' },
    { id: 'p2', key: 'TWO', name: 'Project Two', workspace_slug: 'alpha' },
  ],
  role: 'admin',
})
const token = (name = 'Agent'): Token => ({
  createdAt: 1,
  // oxlint-disable-next-line unicorn/no-null -- A non-expiring token is represented by null in the public DTO.
  expiresAt: null,
  id: 't1',
  // oxlint-disable-next-line unicorn/no-null -- The public DTO records a token that has never been used as null.
  lastUsedAt: null,
  name,
  scopes: '["read","write"]',
})
const grant = (client = 'Claude'): ConnectorGrant => ({
  client,
  clientId: 'client',
  expiresAt: 2_000_000_000,
  grantedAt: 1,
  id: 'c1',
  scopes: ['projektor:read', 'projektor:write'],
})
const groupScope = { groupId: 'g1', workspaceSlug: 'alpha' }
const writeText = vi.fn<Clipboard['writeText']>().mockResolvedValue(undefined)

const groupNameDrafts = (): { rename: string; create: string } => ({
  rename: screen.getByLabelText<HTMLInputElement>('Group name').value,
  create: screen.getByLabelText<HTMLInputElement>('New group name').value,
})
const changeField = (label: string, value: string): void => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}
const clickButton = (name: string): void => {
  fireEvent.click(screen.getByRole('button', { name }))
}
const submitNewGroup = function submitNewGroup(name: string): void {
  fireEvent.change(screen.getByLabelText('New group name'), { target: { value: name } })
  clickButton('Create group')
}

type CreatedToken = Extract<Awaited<ReturnType<typeof Actions.createToken>>, { ok: true }>
const createdToken = (fields: Omit<CreatedToken['value'], 'expiresAt'>): CreatedToken => ({
  ok: true,
  // oxlint-disable-next-line unicorn/no-null -- Successful creation exposes a non-expiring token with a JSON null expiry.
  value: { ...fields, expiresAt: null },
})
const noTokens: Token[] = []
const existingTokens = [token()]
const initialGrants = [grant()]
const refreshedGrants = [grant('Refreshed Claude')]
const tokenManagerView = (initialTokens: Token[]): React.JSX.Element => (
  <TokenManager
    workspaceSlug='alpha'
    mcpUrl='https://api.example/mcp/ws'
    mcpCommandTemplate='claude --header "Authorization: Bearer {{TOKEN}}" https://api.example/mcp/ws'
    initialTokens={initialTokens}
  />
)

const tokensWithoutEndpoint = (initialTokens: Token[]): React.JSX.Element => (
  // oxlint-disable-next-line unicorn/no-null -- The SSR token manager receives null when no MCP endpoint is configured.
  <TokenManager workspaceSlug='alpha' mcpUrl={null} initialTokens={initialTokens} />
)
const copyFromReveal = async (button: string, expected: string): Promise<void> => {
  clickButton(button)
  await waitFor(() => {
    expect(writeText).toHaveBeenCalledWith(expected)
  })
}
const resetSettingsMocks = (): void => {
  request.mockReset()
  nativeSubmitted.mockReset()
  writeText.mockClear()
  mutation.mockReset()
  tokenCreation.mockReset()
  creation.mockReset()
  creation.mockResolvedValue({ ok: true, value: { id: 'created-id' } })
  mutation.mockResolvedValue({ ok: true, value: { ok: true } })
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  })
}

const submitted = async (operation: string, fields: object): Promise<void> => {
  await waitFor(() => {
    expect(request).toHaveBeenLastCalledWith(operation, { ...groupScope, ...fields })
  })
  await waitFor(() => {
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Close' }).disabled).toBe(false)
  })
}

describe('group drafts through removal, creation and navigation', () => {
  beforeEach(resetSettingsMocks)
  afterEach(cleanup)

  test('releases delayed member-removal failures and preserves editor drafts through canonical refresh', async () => {
    const pending = Promise.withResolvers<never>()
    mutation.mockReturnValueOnce(pending.promise)
    const view = render(<GroupManager workspaceSlug='alpha' initialData={groupData()} />)
    fireEvent.click(screen.getAllByRole('button', { name: 'Team' })[0])
    changeField('Group name', 'Unsaved rename')
    fireEvent.click(screen.getByLabelText('Remove Alice'))
    expect(screen.getByRole('button', { name: 'Close' }).hasAttribute('disabled')).toBe(true)
    changeField('New group name', 'New draft while pending')
    const next = groupData()
    next.details[0].name = 'Canonical name'
    view.rerender(<GroupManager workspaceSlug='alpha' initialData={next} />)
    await act(async () => {
      pending.reject(new FunctionError(503, 'Removal unavailable'))
      await Promise.resolve()
    })
    expect({
      reportsFailure: screen.getByRole('alert').textContent.includes('Removal unavailable'),
      closeDisabled: screen.getByRole('button', { name: 'Close' }).hasAttribute('disabled'),
    }).toStrictEqual({ reportsFailure: true, closeDisabled: false })
    expect(groupNameDrafts()).toStrictEqual({ rename: 'Unsaved rename', create: 'New draft while pending' })
    mutation.mockResolvedValueOnce({ ok: true, value: { ok: true } })
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Remove Alice'))
      await Promise.resolve()
    })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('button', { name: 'Close' }).hasAttribute('disabled')).toBe(false)
  })

  test('keeps native group creation drafts after typed failure and clears them only after success', async () => {
    expect.hasAssertions()
    creation.mockResolvedValueOnce({ message: 'Group conflict', ok: false, status: 409 })
    render(<GroupManager workspaceSlug='alpha' initialData={groupData()} />)
    submitNewGroup('Retry team')
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Group conflict')
    })
    expect(screen.getByLabelText<HTMLInputElement>('New group name').value).toBe('Retry team')
    clickButton('Create group')
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('New group name').value).toBe('')
    })
  })

  test('retains the new group draft when switching tabs', () => {
    const data = groupData()
    const view = render(<GroupManager workspaceSlug='alpha' initialData={data} />)
    changeField('New group name', 'Draft across tabs')
    view.rerender(<GroupManager workspaceSlug='alpha' initialData={data} view='members' />)
    expect(screen.queryByLabelText('New group name')).toBeNull()
    view.rerender(<GroupManager workspaceSlug='alpha' initialData={data} view='groups' />)
    expect(screen.getByLabelText<HTMLInputElement>('New group name').value).toBe('Draft across tabs')
  })

  test('never fetches primary lists/details and preserves all active group form drafts on canonical refresh', () => {
    const view = render(<GroupManager workspaceSlug='alpha' initialData={groupData()} />)
    fireEvent.click(screen.getAllByRole('button', { name: 'Team' })[0])
    changeField('Group name', 'Unsaved rename')
    changeField('Description', 'Unsaved description')
    changeField('New group name', 'Unsaved new group')
    const next = groupData()
    next.groups[0].name = 'Server Team'
    next.details[0].name = 'Server Team'
    next.details[0].members = [{ email: 'bob@example.test', name: 'Bob', userId: 'u2' }]
    view.rerender(<GroupManager workspaceSlug='alpha' initialData={next} />)
    expect(screen.getAllByRole('button', { name: 'Server Team' })).toHaveLength(2)
    expect(screen.getByLabelText('Remove Bob')).toBeInstanceOf(Element)
    expect(screen.queryByLabelText('Remove Alice')).toBeNull()
    expect({
      ...groupNameDrafts(),
      description: screen.getByLabelText<HTMLTextAreaElement>('Description').value,
    }).toStrictEqual({ rename: 'Unsaved rename', create: 'Unsaved new group', description: 'Unsaved description' })
    expect(request).not.toHaveBeenCalled()
  })
})

describe('pending rename and editor selection', () => {
  beforeEach(resetSettingsMocks)
  afterEach(cleanup)

  test('blocks other group edits while rename is pending and preserves the draft for retry', async () => {
    expect.hasAssertions()
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof Actions.disconnectConnector>>>()
    mutation.mockReturnValueOnce(pending.promise)
    render(<GroupManager workspaceSlug='alpha' initialData={groupData()} />)
    fireEvent.click(screen.getAllByRole('button', { name: 'Team' })[0])
    changeField('Group name', 'Retry rename')
    clickButton('Rename')
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLTextAreaElement>('Description').disabled).toBe(true)
      expect(screen.getByLabelText('Add a member').hasAttribute('disabled')).toBe(true)
      expect(screen.getByLabelText('Grant a project').hasAttribute('disabled')).toBe(true)
    })
    await act(async () => {
      pending.resolve({ ok: false, message: 'Rename failed', status: 409 })
      await Promise.resolve()
    })
    expect(screen.getByRole('alert').textContent).toContain('Rename failed')
    expect(screen.getByLabelText<HTMLInputElement>('Group name').value).toBe('Retry rename')
    expect(screen.getByLabelText<HTMLTextAreaElement>('Description').disabled).toBe(false)
    clickButton('Rename')
    await waitFor(() => {
      expect(request).toHaveBeenLastCalledWith('renameGroup', { ...groupScope, name: 'Retry rename' })
      expect(screen.queryByRole('alert')).toBeNull()
    })
  })

  test('resets editor drafts when selecting another group and when closing the editor', () => {
    const data = groupData()
    data.details.push({ ...data.details[0], id: 'g2', name: 'Other team', description: 'Other description' })
    data.groups.push({ ...data.groups[0], id: 'g2', name: 'Other team' })
    render(<GroupManager workspaceSlug='alpha' initialData={data} />)
    fireEvent.click(screen.getAllByRole('button', { name: 'Team' })[0])
    changeField('Group name', 'Unsaved rename')
    changeField('Description', 'Unsaved description')
    fireEvent.click(screen.getAllByRole('button', { name: 'Other team' })[0])
    expect(screen.getByLabelText<HTMLInputElement>('Group name').value).toBe('Other team')
    expect(screen.getByLabelText<HTMLTextAreaElement>('Description').value).toBe('Other description')
    clickButton('Close')
    fireEvent.click(screen.getAllByRole('button', { name: 'Team' })[0])
    expect(screen.getByLabelText<HTMLInputElement>('Group name').value).toBe('Team')
    expect(screen.getByLabelText<HTMLTextAreaElement>('Description').value).toBe('Original')
  })
})

describe('group mutation and deletion', () => {
  beforeEach(resetSettingsMocks)
  afterEach(cleanup)

  test('submits rename, description and member controls through typed semantic actions', async () => {
    expect.hasAssertions()
    render(<GroupManager workspaceSlug='alpha' initialData={groupData()} />)
    fireEvent.click(screen.getAllByRole('button', { name: 'Team' })[0])
    changeField('Group name', ' Renamed ')
    clickButton('Rename')
    await submitted('renameGroup', { name: ' Renamed ' })
    changeField('Description', 'New description')
    clickButton('Save description')
    await submitted('describeGroup', { description: 'New description' })
    changeField('Add a member', 'u2')
    clickButton('Add')
    await submitted('addMember', { userId: 'u2' })
    fireEvent.click(screen.getByLabelText('Remove Alice'))
    await submitted('removeMember', { userId: 'u1' })
    Iterable.forEach(['renameGroup', 'describeGroup', 'addMember'], (operation) => {
      expect(nativeSubmitted).toHaveBeenCalledWith(operation, undefined, expect.any(FormData))
    })
  })

  test('submits project role changes, removals and native grants', async () => {
    expect.hasAssertions()
    render(<GroupManager workspaceSlug='alpha' initialData={groupData()} />)
    fireEvent.click(screen.getAllByRole('button', { name: 'Team' })[0])
    changeField('Role for Project One', 'member')
    await submitted('setGrant', { projectId: 'p1', role: 'member' })
    fireEvent.click(screen.getByLabelText('Remove grant for Project One'))
    await submitted('removeGrant', { projectId: 'p1' })
    changeField('Grant a project', 'p2')
    changeField('New grant role', 'admin')
    clickButton('Grant')
    await submitted('setGrant', { projectId: 'p2', role: 'admin' })
    expect(nativeSubmitted).toHaveBeenCalledWith('createGrant', undefined, expect.any(FormData))
  })

  test('creates groups without fake aggregate DTOs and requires deletion confirmation', async () => {
    expect.hasAssertions()
    render(<GroupManager workspaceSlug='alpha' initialData={groupData()} />)
    submitNewGroup('New team')
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith('createGroup', {
        name: 'New team',
        workspaceSlug: 'alpha',
      })
    })
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('New group name').value).toBe('')
    })
    const count = request.mock.calls.length
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[0])
    expect(request).toHaveBeenCalledTimes(count)
    fireEvent.click(screen.getAllByRole('button', { name: 'Yes' })[0])
    await waitFor(() => {
      expect(request).toHaveBeenLastCalledWith('deleteGroup', groupScope)
    })
  })
})

describe('group accessibility and token reveal', () => {
  beforeEach(resetSettingsMocks)
  afterEach(cleanup)

  test('retains accessible tabs, member chips and admin bypass', () => {
    const data = groupData()
    const view = render(<GroupManager workspaceSlug='alpha' initialData={data} />)
    expect(screen.getByRole('heading', { level: 1, name: 'Groups' })).toBeInstanceOf(Element)
    expect(screen.getByText(/Groups grant members access to projects/u)).toBeInstanceOf(Element)
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Groups' }), { key: 'ArrowRight' })
    expect({
      membersFocused: document.activeElement === screen.getByRole('tab', { name: 'Members' }),
      panel: screen.getByRole('tabpanel').id,
    }).toStrictEqual({ membersFocused: true, panel: 'group-tabpanel-groups' })
    const href = screen.getByRole('tab', { name: 'Members' }).getAttribute('href')
    assert.exists(href, 'Expected the Members tab destination')
    const target = new URL(href, 'https://front.example')
    expect({
      path: target.pathname,
      view: target.searchParams.get('view'),
      workspace: target.searchParams.get('workspace'),
    }).toStrictEqual({ path: '/settings/groups', view: 'members', workspace: 'alpha' })
    view.rerender(<GroupManager workspaceSlug='alpha' initialData={data} view='members' />)
    expect({
      panel: screen.getByRole('tabpanel').id,
      pending: screen.getAllByText('Pending: no access').length,
      bypass: screen.getAllByText('All projects (bypasses groups)').length,
    }).toStrictEqual({ panel: 'group-tabpanel-members', pending: 2, bypass: 2 })
  })

  test('renders group information without management controls for a viewer', () => {
    const data = groupData()
    const view = render(<GroupManager workspaceSlug='alpha' initialData={data} view='members' />)
    const viewer = groupData()
    viewer.role = 'viewer'
    viewer.details = []
    view.rerender(<GroupManager workspaceSlug='alpha' initialData={viewer} />)
    expect(screen.getByRole('heading', { level: 1, name: 'Groups' })).toBeInstanceOf(Element)
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Create group' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Team' })).toBeNull()
  })

  // oxlint-disable-next-line eslint/max-statements -- A single token must survive refresh, be copied both ways, then disappear on dismissal and reopening.
  test('preserves token form fields on refresh and reveals/copies the one-time token and SSR MCP template', async () => {
    expect.hasAssertions()
    const view = render(tokenManagerView(existingTokens))
    clickButton('+ New token')
    changeField('Name *', 'Unsaved agent')
    changeField('Expires in (days, optional)', '90')
    fireEvent.click(screen.getByRole('radio', { name: 'Read-only' }))
    view.rerender(tokenManagerView([token('Server token')]))
    expect({
      rows: screen.getAllByText('Server token').length,
      draft: screen.getByLabelText<HTMLInputElement>('Name *').value,
      requests: request.mock.calls.length,
    }).toStrictEqual({ rows: 2, draft: 'Unsaved agent', requests: 0 })
    tokenCreation.mockResolvedValueOnce(
      createdToken({ id: 'new', name: 'Unsaved agent', scopes: ['read'], token: 'pk_test_secret' }),
    )
    clickButton('Create token')
    await waitFor(() => {
      expect(screen.getByText('pk_test_secret')).toBeInstanceOf(Element)
    })
    expect(request).toHaveBeenLastCalledWith('createToken', {
      expiry: '90',
      name: 'Unsaved agent',
      scope: 'read',
      workspaceSlug: 'alpha',
    })
    await copyFromReveal('Copy', 'pk_test_secret')
    await copyFromReveal(
      'Copy command',
      'claude --header "Authorization: Bearer pk_test_secret" https://api.example/mcp/ws',
    )
    view.rerender(tokenManagerView([token('Refreshed token')]))
    expect(screen.getByText('pk_test_secret')).toBeInstanceOf(Element)
    clickButton('Done')
    expect(screen.queryByText('pk_test_secret')).toBeNull()
    clickButton('+ New token')
    expect({
      hasSecret: Boolean(screen.queryByText('pk_test_secret')),
      draft: screen.getByLabelText<HTMLInputElement>('Name *').value,
    }).toStrictEqual({ hasSecret: false, draft: '' })
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByLabelText('Name *'))
    })
  })
})

describe('token validation, retry and revocation', () => {
  beforeEach(resetSettingsMocks)
  afterEach(cleanup)

  // oxlint-disable-next-line eslint/max-statements -- The same draft must survive rejection and retry before the next draft is canceled and reopened.
  test('retains a failed token draft for retry and clears a later draft after cancel', async () => {
    expect.hasAssertions()
    tokenCreation.mockResolvedValueOnce({ ok: false, message: 'Token limit', status: 409 })
    render(tokenManagerView(existingTokens))
    clickButton('+ New token')
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByLabelText('Name *'))
    })
    changeField('Name *', 'Retry token')
    clickButton('Create token')
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Token limit')
    })
    expect(screen.getByLabelText<HTMLInputElement>('Name *').value).toBe('Retry token')
    tokenCreation.mockResolvedValueOnce(
      createdToken({ id: 'retry', name: 'Retry token', scopes: ['read', 'write'], token: 'pk_retry_secret' }),
    )
    clickButton('Create token')
    await waitFor(() => {
      expect(screen.getByText('pk_retry_secret')).toBeInstanceOf(Element)
    })
    expect(request).toHaveBeenLastCalledWith('createToken', {
      expiry: '',
      name: 'Retry token',
      scope: 'readwrite',
      workspaceSlug: 'alpha',
    })
    clickButton('Done')
    clickButton('+ New token')
    changeField('Name *', 'Cancel draft')
    clickButton('Cancel')
    clickButton('+ New token')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByLabelText<HTMLInputElement>('Name *').value).toBe('')
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByLabelText('Name *'))
    })
  })

  test('uses Effect Standard Schema to reject whitespace group names and fractional/out-of-range token expiry', async () => {
    expect.hasAssertions()
    const view = render(<GroupManager workspaceSlug='alpha' initialData={groupData()} />)
    changeField('New group name', '  ')
    await waitFor(() => {
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Create group' }).disabled).toBe(true)
    })
    expect(screen.getByRole('alert').textContent).toContain('Group name is required')
    view.unmount()
    render(tokensWithoutEndpoint(noTokens))
    clickButton('+ New token')
    changeField('Name *', 'Agent')
    changeField('Expires in (days, optional)', '1.5')
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('whole number')
    })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Create token' }).disabled).toBe(true)
    expect(request).not.toHaveBeenCalled()
  })
})

describe('token revoke controls', () => {
  beforeEach(resetSettingsMocks)
  afterEach(cleanup)

  test('keeps revoke controls independent while token creation is pending', async () => {
    expect.hasAssertions()
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof Actions.createToken>>>()
    tokenCreation.mockReturnValueOnce(pending.promise)
    render(tokensWithoutEndpoint(existingTokens))
    clickButton('+ New token')
    changeField('Name *', 'Pending token')
    clickButton('Create token')
    await waitFor(() => {
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Creating…' }).disabled).toBe(true)
    })
    fireEvent.click(screen.getAllByRole('button', { name: 'Revoke' })[0])
    fireEvent.click(screen.getAllByRole('button', { name: 'Yes' })[0])
    await waitFor(() => {
      expect(request).toHaveBeenLastCalledWith('revokeToken', { tokenId: 't1', workspaceSlug: 'alpha' })
    })
    await act(async () => {
      pending.resolve({ ok: false, message: 'Try again', status: 409 })
      await Promise.resolve()
    })
    expect(screen.getByLabelText<HTMLInputElement>('Name *').value).toBe('Pending token')
  })

  test('requires token revoke confirmation and retains expected failure/retry controls', async () => {
    expect.hasAssertions()
    render(tokensWithoutEndpoint(existingTokens))
    fireEvent.click(screen.getAllByRole('button', { name: 'Revoke' })[0])
    expect(request).not.toHaveBeenCalled()
    mutation.mockResolvedValueOnce({ message: 'Denied', ok: false, status: 403 })
    fireEvent.click(screen.getAllByRole('button', { name: 'Yes' })[0])
    await waitFor(() => {
      expect(screen.getAllByRole('alert')[0].textContent).toContain('Denied')
    })
    fireEvent.click(screen.getAllByRole('button', { name: 'Yes' })[0])
    await waitFor(() => {
      expect(request).toHaveBeenLastCalledWith('revokeToken', {
        tokenId: 't1',
        workspaceSlug: 'alpha',
      })
    })
  })
})

describe('connector refresh and agent guide', () => {
  beforeEach(resetSettingsMocks)
  afterEach(cleanup)

  test('refreshes connector rows without state copies and retains disconnect confirmation/failure/retry', async () => {
    expect.hasAssertions()
    const view = render(<ConnectorManager workspaceSlug='alpha' initialGrants={initialGrants} />)
    view.rerender(<ConnectorManager workspaceSlug='alpha' initialGrants={refreshedGrants} />)
    expect(screen.getAllByText('Refreshed Claude')).toHaveLength(2)
    expect(request).not.toHaveBeenCalled()
    fireEvent.click(screen.getAllByRole('button', { name: 'Disconnect' })[0])
    expect(request).not.toHaveBeenCalled()
    mutation.mockResolvedValueOnce({ message: 'Denied', ok: false, status: 403 })
    fireEvent.click(screen.getAllByRole('button', { name: 'Yes' })[0])
    await waitFor(() => {
      expect(screen.getAllByRole('alert')[0].textContent).toContain('Denied')
    })
    fireEvent.click(screen.getAllByRole('button', { name: 'Yes' })[0])
    await waitFor(() => {
      expect(request).toHaveBeenLastCalledWith('disconnect', {
        connectorId: 'c1',
        workspaceSlug: 'alpha',
      })
    })
  })

  test('preserves every guide step and copies the refreshed server URL', async () => {
    expect.hasAssertions()
    const view = render(<ConnectAgentGuide workspaceSlug='alpha' mcpUrl='https://api.example/mcp/first' />)
    view.rerender(<ConnectAgentGuide workspaceSlug='alpha' mcpUrl='https://api.example/mcp/second' />)
    expect(screen.getByText(/leave request headers empty/u)).toBeInstanceOf(Element)
    expect(screen.getByText(/approve the consent screen/u)).toBeInstanceOf(Element)
    clickButton('Copy')
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('https://api.example/mcp/second')
    })
  })
})
