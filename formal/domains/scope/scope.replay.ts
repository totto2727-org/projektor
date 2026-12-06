import { Array, Schema } from 'effect'
import { makeCoreClient } from 'projektor/core-client'
import { assert, describe, expect, test } from 'vite-plus/test'

import { createCoreFixtureSession, env } from '#api/test/fixture-api.ts'
import { ScopeOptionsSchema, WebRequestSchema } from '#core/web/scope.ts'
import { runTestEffect, runInOrder } from '#tests/run-effect.ts'

const Policy = Schema.Literals(['Both', 'NoGrantX', 'OnlyA', 'OnlyB', 'Neither'])
const policies: (typeof Policy.Type)[] = ['Both', 'NoGrantX', 'OnlyA', 'OnlyB', 'Neither']
const Request = Schema.Struct({
  url: Schema.String,
  headers: Schema.optional(WebRequestSchema.fields.headers),
  options: Schema.optional(ScopeOptionsSchema),
})
const Input = Schema.Struct({ policy: Policy, request: Request })
const decode = Schema.decodeEffect(Schema.fromJsonString(Input))
const raw = import.meta.glob<string>(['./scope-requests.tmp.ndjson', './scope-fixture.tmp.sql'], {
  eager: true,
  import: 'default',
  query: '?raw',
})
const resource = (key: string): string => {
  const text = raw[key]
  assert.isString(text)
  return text.trim()
}
const configure = async (policy: typeof Policy.Type): Promise<void> => {
  const steps = [
    env.DB.prepare("DELETE FROM workspace_members WHERE user_id='scope-u'"),
    env.DB.prepare("DELETE FROM user_group_members WHERE user_id='scope-u' AND group_id='scope-gx'"),
  ]
  if (policy !== 'Neither' && policy !== 'OnlyB') {
    steps.push(
      env.DB.prepare(
        "INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES('scope-a','scope-u','member',1)",
      ),
    )
  }
  if (policy !== 'Neither' && policy !== 'OnlyA') {
    steps.push(
      env.DB.prepare(
        "INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES('scope-b','scope-u','admin',1)",
      ),
    )
  }
  if (policy !== 'NoGrantX') {
    steps.push(
      env.DB.prepare(
        "INSERT INTO user_group_members(group_id,user_id,added_by,added_at) VALUES('scope-gx','scope-u','scope-u',1)",
      ),
    )
  }
  await env.DB.batch(steps)
}
const emit = (wire: string): void => {
  // oxlint-disable-next-line no-console -- Compare actual native observation outside the Worker; no expected output enters the binding.
  console.log(`PROJEKTOR_SCOPE ${wire}`)
}
const replay = async (inputs: (typeof Input.Type)[]): Promise<void> => {
  const session = await createCoreFixtureSession({
    ENVIRONMENT: 'development',
    DEV_USER_EMAIL: 'scope-test@example.invalid',
    ADMIN_EMAILS: '',
    AUTO_JOIN_ROLE: 'none',
    WORKSPACE_DOMAIN_MAP: '',
  })
  const core = makeCoreClient(session)
  await runInOrder(policies, async (policy): Promise<void> => {
    await configure(policy)
    await runInOrder(
      inputs.filter((input) => input.policy === policy),
      async ({ request }): Promise<void> => {
        const wire = await runTestEffect(
          core.browserScope({ method: 'GET', url: request.url, headers: request.headers ?? [] }, request.options),
        )
        emit(wire)
      },
    )
  })
}
const replayDeadlineMs = 90_000

describe('browser scope', () => {
  test(
    'uses current grants and memberships when resolving native browser requests',
    { timeout: replayDeadlineMs },
    async () => {
      expect.hasAssertions()
      const inputs = await Promise.all(
        resource('./scope-requests.tmp.ndjson')
          .split('\n')
          .map(async (line) => runTestEffect(decode(line))),
      )
      expect(inputs).toSatisfy(Array.isArrayNonEmpty)
      await env.DB.exec(resource('./scope-fixture.tmp.sql'))
      await replay(inputs)
    },
  )
})
