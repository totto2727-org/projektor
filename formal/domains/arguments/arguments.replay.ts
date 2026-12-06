import { Array, Iterable, Schema } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { coreMCPTools } from '#api/mcp/core-tools.ts'
import { validateToolArgs } from '#api/mcp/validate-args.ts'
import type { ArgIssue } from '#api/mcp/validate-args.ts'
import { capabilityForMcpTool, tokenAllows } from '#contracts/auth-scopes.ts'
import { runTestEffect } from '#tests/run-effect.ts'

const Packet = Schema.Struct({
  name: Schema.String,
  arguments: Schema.JsonObject,
  scopes: Schema.optional(Schema.Array(Schema.String)),
})
const decode = Schema.decodeEffect(Schema.fromJsonString(Packet))
const raw = import.meta.glob<string>('./arguments-requests.tmp.ndjson', {
  eager: true,
  import: 'default',
  query: '?raw',
})
const definitions = new Map(coreMCPTools.map((tool) => [tool.name, tool.inputSchema]))
const sample = ({ name, scopes, arguments: args }: typeof Packet.Type): { decision: string; issues?: ArgIssue[] } => {
  if (scopes && !tokenAllows(scopes, capabilityForMcpTool(name))) {
    return { decision: 'Insufficient' }
  }
  const shape = definitions.get(name)
  if (!shape) {
    return { decision: 'UnknownTool' }
  }
  const issues = validateToolArgs(shape, args)
  return Array.isArrayNonEmpty(issues) ? { decision: 'Validation', issues } : { decision: 'ToHandler' }
}
const emit = (wire: string): void => {
  // oxlint-disable-next-line no-console -- Return the actual boundary result; no business handler or storage capability is invoked.
  console.log(`PROJEKTOR_ARGUMENT ${wire}`)
}
describe('named tool argument preflight', () => {
  test('evaluates the registered predicates without running any tool handler', async () => {
    expect.hasAssertions()
    const text = raw['./arguments-requests.tmp.ndjson']
    assert.isString(text)
    const lines = text.trim().split('\n')
    expect(lines).toSatisfy(Array.isArrayNonEmpty)
    const inputs = await Promise.all(lines.map(async (line) => runTestEffect(decode(line))))
    Iterable.forEach(inputs, (input) => {
      emit(JSON.stringify(sample(input)))
    })
  })
})
