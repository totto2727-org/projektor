import { assert, describe, expect, test } from '@effect/vitest'
import { Result, Schema } from 'effect'
import { McpSchema } from 'effect/ai'

import { coreMCPTools } from '#api/mcp/core-tools.ts'
import { validateToolArgs } from '#api/mcp/validate-args.ts'
import { MAX_ISSUE_COMMENT_LENGTH } from '#contracts/issue-limits.ts'

const decodeTool = Schema.decodeResult(Schema.fromJsonString(McpSchema.Tool))
const decodeCallArguments = Schema.decodeResult(McpSchema.CallTool.payloadSchema)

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
    expect(validateToolArgs(inputSchema, args)).toStrictEqual([])
  })

  test('reports missing and incorrectly typed required arguments', () => {
    const inputSchema = inputSchemaFor('get_sprint')
    const omitted = omittedArgumentsFor('get_sprint')

    expect(validateToolArgs(inputSchema, omitted)).toStrictEqual([{ path: 'id', message: 'is required' }])
    expect(validateToolArgs(inputSchema, { id: 123 })).toStrictEqual([
      { path: 'id', message: 'must be string, got number' },
    ])
  })

  test('reports nested argument paths and allowed values', () => {
    const inputSchema = inputSchemaFor('compose_playbook')
    const args = { name: 'epic-goal', params: { variant: 'invalid' } }

    expect(validateToolArgs(inputSchema, args)).toStrictEqual([
      { path: 'params.epicRef', message: 'is required' },
      { path: 'params.variant', message: 'must be one of "bounded", "full"' },
    ])
  })

  test.each(['add_comment', 'update_comment'])('%s advertises the Core Unicode comment constraints', (name) => {
    const schema = inputSchemaFor(name)

    expect(schema.properties?.body).toMatchObject({ type: 'string', minLength: 1, maxLength: MAX_ISSUE_COMMENT_LENGTH })
  })

  test('checks required keys even without property constraints', () => {
    const inputSchema = { type: 'object', required: ['query'] }
    const omitted = omittedArgumentsFor('lookup')

    expect(validateToolArgs(inputSchema, omitted)).toStrictEqual([{ path: 'query', message: 'is required' }])
    expect(validateToolArgs(inputSchema, { query: 'text' })).toStrictEqual([])
  })
})
