import { Effect, Iterable, Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'
import { z } from 'zod'

import { TOOL_DOMAINS } from '#api/mcp/catalog.ts'
import { apiRoutes } from '#api/routes/route-catalog.ts'
import { env } from '#api/test/fixture-api.ts'
import { ApiResults } from '#contracts/api-results.ts'
import { makeApiCoreHandlers } from '#core/api/operations.ts'
import { makeWebCoreHandlers } from '#core/web/operations.ts'

const emit = (family: string, id: string, value: unknown): void => {
  // oxlint-disable-next-line no-console -- The offline inventory collector reads this record from the local Workerd output.
  console.log(`PROJEKTOR_INTERFACE ${JSON.stringify({ family, id, value })}`)
}
const modules = import.meta.glob<Record<string, unknown>>('/src/contracts/inputs/*.ts', { eager: true })
const exportInputs = (): void => {
  Iterable.forEach(Object.entries(modules), ([file, exports]) => {
    const group = /\/(?<group>[^/]+)\.ts$/u.exec(file)?.groups?.group
    Iterable.forEach(Object.entries(exports), ([name, shape]) => {
      if (shape instanceof z.ZodType) {
        const json = z.toJSONSchema(shape, { io: 'input', unrepresentable: 'any' })
        emit('domain-input', `${group}/${name}`, json)
      }
    })
  })
}
const exportCatalog = async (): Promise<void> => {
  const unavailable = Effect.die('Inventory must not acquire runtime capabilities')
  Iterable.forEach(apiRoutes, ({ method, path }) => {
    emit('api', `${method} ${path}`, 'Effect HTTP route')
  })
  Iterable.forEach(TOOL_DOMAINS, ({ domain, tools }) => {
    Iterable.forEach(tools, ({ name, inputSchema, annotations, description }) => {
      emit('mcp', name, { domain, inputSchema, annotations, description })
    })
  })
  const apiNames = Object.keys(makeApiCoreHandlers(unavailable))
  const webNames = Object.keys(makeWebCoreHandlers(unavailable))
  Iterable.forEach(apiNames, (name) => {
    emit('core-api', name, 'named RPC')
  })
  Iterable.forEach(webNames, (name) => {
    emit('core-web', name, 'named RPC')
  })
  Iterable.forEach(Object.entries(ApiResults), ([name, shape]) => {
    emit('core-result', name, Schema.toJsonSchemaDocument(Schema.toCodecJson(shape)))
  })
  exportInputs()
  const ddl = await env.DB.prepare(
    "SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type,name",
  ).all<{ type: string; name: string; sql: string }>()
  Iterable.forEach(ddl.results, ({ type, name, sql }) => {
    emit('local-ddl', `${type} ${name}`, sql)
  })
}
describe('portable interface inventory', () => {
  test('exports the registered native interfaces without invoking a handler', async () => {
    await exportCatalog()
    expect(apiRoutes).not.toStrictEqual([])
  })
})
