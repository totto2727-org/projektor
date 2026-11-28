import { Schema } from 'effect'
import { expect } from 'vite-plus/test'

import { env } from '#api/test/fixture-api.ts'
import { seedProjectFixture } from '#api/test/helpers.ts'
import { fetchNativeMcpTool } from '#api/test/native-fetch.ts'
import type { McpToolRequest } from '#api/test/native-fetch.ts'
import { ItemsResponse, McpRpcResponse, parseNativeMcpText, readNativeJson } from '#api/test/response-json.ts'

export const raiseResponseRateLimit = function raiseResponseRateLimit(): () => void {
  const previous = env.RATE_LIMIT_API_MAX
  env.RATE_LIMIT_API_MAX = '1000'
  return () => {
    env.RATE_LIMIT_API_MAX = previous
  }
}
export const seedResponseContext = async function seedResponseContext(
  context: ResponseShapingTestContext,
): Promise<void> {
  context.fixture = await seedProjectFixture()
}

export interface ResponseShapingTestContext {
  fixture: Awaited<ReturnType<typeof seedProjectFixture>>
}

type ResponseShapingAuth = Pick<ResponseShapingTestContext['fixture'], 'token' | 'workspaceId'>
export const CursorPage = Schema.Struct({ ...ItemsResponse.fields, next: Schema.optional(Schema.String) })

export const tool = async function tool<S extends Schema.Constraint>(
  { token, workspaceId }: ResponseShapingAuth,
  params: McpToolRequest,
  shape: S,
): Promise<S['Type']> {
  const response = await fetchNativeMcpTool(workspaceId, params, {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  })
  const body = await readNativeJson(response, McpRpcResponse)
  expect(body.result?.isError).toBeUndefined()
  return parseNativeMcpText(body.result?.content?.[0].text ?? 'null', shape)
}
