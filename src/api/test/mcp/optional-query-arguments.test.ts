import { beforeAll, describe, expect, test } from 'vite-plus/test'

import { authHeaders, seedFixture, toolError } from '#api/test/helpers.ts'

import { raiseCatalogRateLimit, rpc } from './arg-validation-scenario-fixture.ts'

describe('covers PROJ-920: MCP tool arguments are type-checked before the handler runs', () => {
  beforeAll(raiseCatalogRateLimit)

  test('treats optional query nullish values at the MCP tool boundary', async () => {
    const testFixture = await seedFixture({ role: 'owner' })
    const headers = authHeaders(testFixture.token, testFixture.workspace.slug)

    const issueList = await rpc(testFixture.workspace.id, headers, {
      name: 'list_issues',
      // oxlint-disable-next-line unicorn/no-null -- MCP accepts an explicit null body length for the optional query argument.
      arguments: { bodyChars: null },
    })
    expect(toolError(issueList)).toBeUndefined()

    const wikiSearch = await rpc(testFixture.workspace.id, headers, {
      name: 'search_wiki',
      // oxlint-disable-next-line unicorn/no-null -- The initial wiki search accepts an explicitly null cursor.
      arguments: { cursor: null, query: 'no matching test page' },
    })
    expect(toolError(wikiSearch)).toBeUndefined()

    const wikiChanges = await rpc(testFixture.workspace.id, headers, {
      name: 'list_wiki_changes',
      // oxlint-disable-next-line unicorn/no-null -- Wiki changes accepts a supplied null start time.
      arguments: { since: null },
    })
    expect(toolError(wikiChanges)?.code).toBe('validation')
  })

  test('still reports missing required arguments by name (PROJ-877)', async () => {
    const testFixture = await seedFixture({ role: 'owner' })
    const headers = authHeaders(testFixture.token, testFixture.workspace.slug)
    const res = await rpc(testFixture.workspace.id, headers, {
      name: 'create_issue',
      arguments: {},
    })
    const err = toolError(res)
    expect(err?.code).toBe('validation')
    expect(err?.message).toContain('Missing required argument(s)')
    expect(err?.fields).toBeDefined()
    expect(err?.fields).toHaveProperty('title')
  })
})
