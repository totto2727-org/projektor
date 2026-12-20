import { describe, expect, test } from '@effect/vitest'
import { Iterable, Predicate, Schema } from 'effect'

import { hashWorkflowContent } from '#commands/workflow.ts'
import { ApiResults } from '#contracts/api-results.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { authHeaders, seedFixture, toolError } from './helpers.ts'
import { stringifyOrderedFields, fetchNativeApi, fetchNativeMcpTool } from './native-fetch.ts'
import { RpcTextResponse, parseNativeMcpText, readNativeJson, readNativeMcpResultText } from './response-json.ts'

const workflowResultText = async function workflowResultText(
  workspaceId: string,
  headers: Record<string, string>,
  args?: { ifVersion?: string },
): Promise<string> {
  const response = await fetchNativeMcpTool(workspaceId, { arguments: args, name: 'get_workflow' }, headers)
  const { result } = await readNativeJson(response, RpcTextResponse)
  return readNativeMcpResultText(result)
}

type TestData = Readonly<{
  slug: string
  token: string
  workspaceId: string
}>

const seedTestData = async function seedTestData(): Promise<TestData> {
  const fixture = await seedFixture()
  const { token } = fixture
  const { slug } = fixture.workspace
  const workspaceId = fixture.workspace.id
  return { slug, token, workspaceId }
}

describe('workflow spec', () => {
  test('handles GET /api/workflow returns the spec content plus a version', async () => {
    expect.hasAssertions()

    const { slug, token } = await seedTestData()
    const res = await fetchNativeApi('http://localhost/api/workflow', {
      headers: authHeaders(token, slug),
    })

    expect(res.status).toBe(200)

    const body = await readNativeJson(
      res,
      Schema.Struct({
        content: Schema.String,
        description: Schema.String,
        title: Schema.String,
        version: Schema.String,
      }),
    )

    expect(body.title).toBe('Workflow spec')

    Iterable.forEach(
      [
        'Definition of ready',
        'Human gates',
        '## Playbooks',
        'get_playbook("epic-goal")',
        '**Human-authored files**',
        '`README.md`',
        'PROJ-914',
      ],
      (requirement) => {
        expect(body.content).toContain(requirement)
      },
    )

    // PROJ-933: a stable content-hash version accompanies the spec.
    expect(body.version).toSatisfy(Predicate.isString)
    expect(body.version.length).toBeGreaterThan(0)
  })

  test('covers MCP get_workflow returns the same content as REST', async () => {
    const { slug, token, workspaceId } = await seedTestData()
    const restRes = await fetchNativeApi('http://localhost/api/workflow', {
      headers: authHeaders(token, slug),
    })
    const restBody = await readNativeJson(restRes, ApiResults.apiGetWorkflow)

    const text = await workflowResultText(workspaceId, authHeaders(token, slug))
    const mcpBody = parseNativeMcpText(text, ApiResults.apiGetWorkflow)

    expect(mcpBody).toStrictEqual(restBody)
  })

  /*
   * PROJ-933: version present, stable across requests/processes, and the same on both
   * surfaces.
   */
})

describe('workflow version checks', () => {
  test('version is present and stable across repeated requests', async () => {
    const { slug, token, workspaceId } = await seedTestData()
    const res1 = await fetchNativeApi('http://localhost/api/workflow', {
      headers: authHeaders(token, slug),
    })
    const body1 = await readNativeJson(res1, Schema.Struct({ version: Schema.String }))

    const res2 = await fetchNativeApi('http://localhost/api/workflow', {
      headers: authHeaders(token, slug),
    })
    const body2 = await readNativeJson(res2, Schema.Struct({ version: Schema.String }))

    expect(body1.version).toBe(body2.version)

    const text = await workflowResultText(workspaceId, authHeaders(token, slug))
    const mcpBody = parseNativeMcpText(text, Schema.Struct({ version: Schema.String }))

    expect(mcpBody.version).toBe(body1.version)
  })

  test('matching ifVersion over MCP returns only { unchanged: true, version }', async () => {
    const { slug, token, workspaceId } = await seedTestData()
    const first = await workflowResultText(workspaceId, authHeaders(token, slug))
    const { version } = parseNativeMcpText(first, Schema.Struct({ version: Schema.String }))

    const second = await workflowResultText(workspaceId, authHeaders(token, slug), { ifVersion: version })
    const body = parseNativeMcpText(second, Schema.Unknown)

    expect(body).toStrictEqual({ unchanged: true, version })
  })

  test('matching ifVersion over REST returns only { unchanged: true, version }', async () => {
    const { slug, token } = await seedTestData()
    const first = await fetchNativeApi('http://localhost/api/workflow', {
      headers: authHeaders(token, slug),
    })
    const { version } = await readNativeJson(first, Schema.Struct({ version: Schema.String }))

    const second = await fetchNativeApi(`http://localhost/api/workflow?ifVersion=${version}`, {
      headers: authHeaders(token, slug),
    })

    expect(second.status).toBe(200)

    const body = await readNativeJson(second, Schema.Unknown)

    expect(body).toStrictEqual({ unchanged: true, version })
  })

  test('a mismatched ifVersion returns the full content (MCP and REST)', async () => {
    const { slug, token, workspaceId } = await seedTestData()
    const text = await workflowResultText(workspaceId, authHeaders(token, slug), { ifVersion: 'not-the-real-version' })
    const mcpBody = parseNativeMcpText(text, Schema.Struct({ content: Schema.String }))

    expect(mcpBody.content).toContain('Definition of ready')
    expect(mcpBody).not.toHaveProperty('unchanged')

    const restRes = await fetchNativeApi('http://localhost/api/workflow?ifVersion=not-the-real-version', {
      headers: authHeaders(token, slug),
    })

    expect(restRes.status).toBe(200)

    const restBody = await readNativeJson(
      restRes,
      Schema.Struct({ content: Schema.String, unchanged: Schema.optional(Schema.Boolean) }),
    )

    expect(restBody.content).toContain('Definition of ready')
    expect(restBody.unchanged).toBeUndefined()
  })

  test('an absent ifVersion returns the full content, not unchanged', async () => {
    const { slug, token } = await seedTestData()
    const res = await fetchNativeApi('http://localhost/api/workflow', {
      headers: authHeaders(token, slug),
    })
    const body = await readNativeJson(
      res,
      Schema.Struct({ content: Schema.String, unchanged: Schema.optional(Schema.Boolean) }),
    )

    expect(body.content).toContain('Definition of ready')
    expect(body.unchanged).toBeUndefined()
  })
})

describe('workflow content hash and validation', () => {
  test('hashWorkflowContent changes when content changes and is stable for the same content', async () => {
    await seedTestData()
    const a1 = await runTestEffect(hashWorkflowContent('some spec content'))
    const a2 = await runTestEffect(hashWorkflowContent('some spec content'))
    const differentHash = await runTestEffect(hashWorkflowContent('some different spec content'))

    expect(a1).toBe(a2)
    expect(a1).not.toBe(differentHash)
  })

  test('version is the hash of the whole returned payload (title, description, content)', async () => {
    const { slug, token } = await seedTestData()
    const res = await fetchNativeApi('http://localhost/api/workflow', {
      headers: authHeaders(token, slug),
    })
    const body = await readNativeJson(
      res,
      Schema.Struct({
        content: Schema.String,
        description: Schema.String,
        title: Schema.String,
        version: Schema.String,
      }),
    )

    const expectedVersion = await runTestEffect(
      hashWorkflowContent(
        stringifyOrderedFields([
          ['title', body.title],
          ['description', body.description],
          ['content', body.content],
        ]),
      ),
    )

    expect(body.version).toBe(expectedVersion)
  })

  test('ifVersion longer than 64 chars is rejected', async () => {
    const { slug, token } = await seedTestData()
    const res = await fetchNativeApi(`http://localhost/api/workflow?ifVersion=${'a'.repeat(65)}`, {
      headers: authHeaders(token, slug),
    })

    expect(res.status).toBe(400)
  })

  test('an invalid ifVersion type over MCP returns a validation tool error', async () => {
    const { slug, token, workspaceId } = await seedTestData()
    const res = await fetchNativeMcpTool(
      workspaceId,
      { arguments: { ifVersion: 42 }, name: 'get_workflow' },
      authHeaders(token, slug),
    )

    expect(toolError(await readNativeJson(res, Schema.Unknown))?.code).toBe('validation')
  })

  test('an invalid ifVersion type over REST (repeated query param) is a 400 validation error', async () => {
    const { slug, token } = await seedTestData()
    const res = await fetchNativeApi('http://localhost/api/workflow?ifVersion=a&ifVersion=b', {
      headers: authHeaders(token, slug),
    })

    expect(res.status).toBe(400)
  })
})
