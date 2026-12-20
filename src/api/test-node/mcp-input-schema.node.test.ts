import { assert, describe, expect, test } from '@effect/vitest'
import { Iterable, Result, Schema } from 'effect'
import { McpSchema } from 'effect/ai'

import { coreMCPTools } from '#api/mcp/core-tools.ts'
import { ValidationError } from '#contracts/errors.ts'
import { ComposePlaybookSchema } from '#contracts/inputs/playbooks.ts'
import { MAX_ISSUE_COMMENT_LENGTH } from '#contracts/issue-limits.ts'

const decodeTool = Schema.decodeResult(Schema.fromJsonString(McpSchema.Tool))
const decodeCallArguments = Schema.decodeResult(McpSchema.CallTool.payloadSchema)
const decodeComposePlaybook = Schema.decodeUnknownResult(ComposePlaybookSchema)

const omittedArgumentsFor = (name: string): Readonly<Record<string, unknown>> => {
  const decoded = decodeCallArguments({ name })
  const { arguments: args } = Result.getOrThrow(decoded)
  assert(args, 'The MCP decoder must supply an argument record when omitted')
  return args
}

const inputSchemaFor = (name: string): McpSchema.ToolJson => {
  const tool = coreMCPTools.find((candidate) => candidate.name === name)
  assert(tool, `Missing MCP tool ${name}`)
  const { description, inputSchema } = tool
  const json = JSON.stringify({ name, description, inputSchema })
  return Result.getOrThrow(decodeTool(json)).inputSchema
}

describe('tool input schemas', () => {
  test('every registered core MCP tool decodes against McpSchema.Tool', () => {
    expect.hasAssertions()

    Iterable.forEach(coreMCPTools, (tool) => {
      const schema = inputSchemaFor(tool.name)

      expect(schema.type).toBe('object')
    })
  })

  test.each([
    'list_groups',
    'list_member_groups',
    'list_playbooks',
    'list_task_statuses',
    'list_task_types',
    'purge_wiki_trash',
    'list_wiki_watches',
    'list_workspaces',
    'list_members',
    'get_workspace_brand',
  ])('%s advertises an object schema and accepts omitted arguments', (name) => {
    const inputSchema = inputSchemaFor(name)
    const args = omittedArgumentsFor(name)

    expect(inputSchema).toStrictEqual({ type: 'object' })
    expect(Object.keys(args)).toStrictEqual([])
  })

  test('advertises required arguments for single-entity tools', () => {
    const inputSchema = inputSchemaFor('get_sprint')

    expect(inputSchema.required).toContain('id')
    expect(inputSchema.properties?.id).toMatchObject({ type: 'string' })
  })

  test('reports nested argument validation errors for compose_playbook', () => {
    const inputSchema = inputSchemaFor('compose_playbook')

    expect(inputSchema.required).toStrictEqual(['name', 'params'])

    const decoded = decodeComposePlaybook({ name: 'epic-goal', params: { variant: 'invalid' } })
    assert(Result.isFailure(decoded))

    expect(ValidationError.fromSchemaError(decoded.failure).issues.fieldErrors).toHaveProperty('params')
  })

  test.each(['add_comment', 'update_comment'])('%s advertises the Core Unicode comment constraints', (name) => {
    const schema = inputSchemaFor(name)

    expect(schema.properties?.body).toMatchObject({ type: 'string', minLength: 1, maxLength: MAX_ISSUE_COMMENT_LENGTH })
  })
})
