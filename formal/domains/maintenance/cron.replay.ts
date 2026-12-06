import { createExecutionContext, createScheduledController, waitOnExecutionContext } from 'cloudflare:test'
import { env as nativeApiEnv } from 'cloudflare:workers'
import { Array, Schema } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { env } from '#api/test/fixture-api.ts'
import { scheduled } from '#api/worker.ts'
import { runInOrder, runTestEffect } from '#tests/run-effect.ts'

const Fault = Schema.Struct({ name: Schema.Literal('retentionFault'), params: Schema.Struct({ on: Schema.Boolean }) })
const Continuation = Schema.Struct({
  name: Schema.Literal('continuation'),
  params: Schema.Struct({ to: Schema.Literals(['Grants', 'Invalid']) }),
})
const Command = Schema.Union([Fault, Continuation, Schema.Struct({ name: Schema.Literals(['tick', 'addStray']) })])
const decode = Schema.decodeEffect(Schema.fromJsonString(Command))
const raw = import.meta.glob<string>(['./maintenance-*.tmp.ndjson', './maintenance-*.tmp.sql'], {
  eager: true,
  import: 'default',
  query: '?raw',
})
const resource = (key: string): string => {
  const text = raw[key]
  assert.isString(text)
  return text.trim()
}
const wikiKey = 'cron:wiki-trash-purge:cursor'
const oauthKey = 'cron:oauth-purge:continuation:v1'
const apply = async (cmd: typeof Command.Type): Promise<void> => {
  switch (cmd.name) {
    case 'retentionFault': {
      const sql = cmd.params.on
        ? "CREATE TRIGGER cron_formal_block BEFORE DELETE ON activity WHEN OLD.workspace_id='cron-w' BEGIN SELECT RAISE(ABORT,'fixture retention unavailable'); END"
        : 'DROP TRIGGER cron_formal_block'
      await env.DB.prepare(sql).run()
      return
    }
    case 'continuation': {
      const phase = cmd.params.to === 'Grants' ? 'grants' : 'fixture-invalid'
      await env.KV.put(oauthKey, JSON.stringify({ phase }))
      return
    }
    case 'addStray': {
      await env.DB.prepare("INSERT INTO wiki_fts(rowid,title,content) VALUES(900000002,'fixture-stray','later')").run()
      return
    }
    case 'tick': {
      const ctx = createExecutionContext()
      scheduled(createScheduledController({ cron: '0 3 * * *' }), nativeApiEnv, ctx)
      await waitOnExecutionContext(ctx)
      return
    }
    default: {
      assert.fail('Unknown cron action')
    }
  }
}
const emit = (data: object): void => {
  // oxlint-disable-next-line no-console -- The port oracle reads durable observations, never expected values.
  console.log(`PROJEKTOR_CRON ${JSON.stringify(data)}`)
}
const observe = async (): Promise<void> => {
  const [counts, wiki, oauth, marker] = await Promise.all([
    env.DB.prepare(resource('./maintenance-sample.tmp.sql')).first<Record<string, number>>(),
    env.KV.get<{ workspaceIds: string[] }>(wikiKey, 'json'),
    env.KV.get<{ phase: string }>(oauthKey, 'json'),
    env.KV.get('maint:fts-dedupe-0065'),
  ])
  assert.isDefined(counts)
  emit({ ...counts, wikiCursor: wiki?.workspaceIds ?? [], oauth: oauth?.phase ?? 'absent', ftsMarked: marker === '1' })
}
const deadlineMs = 90_000
describe('scheduled maintenance', () => {
  test(
    'forwards each API event across its real Core binding while jobs recover independently',
    { timeout: deadlineMs },
    async () => {
      expect.hasAssertions()
      const inputs = await Promise.all(
        resource('./maintenance-requests.tmp.ndjson')
          .split('\n')
          .map(async (line) => runTestEffect(decode(line))),
      )
      expect(inputs).toSatisfy(Array.isArrayNonEmpty)
      await env.DB.exec(resource('./maintenance-setup.tmp.sql'))
      await env.KV.put(wikiKey, JSON.stringify({ workspaceIds: ['cron-w'] }))
      await runInOrder(inputs, async (cmd): Promise<void> => {
        await apply(cmd)
        await observe()
      })
    },
  )
})
