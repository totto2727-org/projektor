import { describe, expect, onTestFinished, test } from '@effect/vitest'
import { Effect, Result, Schema } from 'effect'

import { getFeedbackSource, listFeedbackSources, updateFeedbackSource } from '#commands/feedback-sources.ts'
import { hashFeedbackToken, submitFeedback } from '#commands/feedback.ts'
import type { ServiceCtx } from '#commands/types.ts'
import { ApiSubmittedFeedback } from '#contracts/api-public.ts'
import { ApiResults } from '#contracts/api-results.ts'
import { coreReply, coreReplyCodec } from '#core/contract.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { inMemoryKV, inMemoryR2 } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

const seed = (): { ctx: ServiceCtx; sqlite: ReturnType<typeof createTestDatabase>['sqlite'] } => {
  const { db, sqlite, close } = createTestDatabase()
  onTestFinished(close)
  sqlite.exec(`
    INSERT INTO users (id,email,name,created_at) VALUES ('u','user@example.test','User',1);
    INSERT INTO workspaces (id,name,slug,created_at) VALUES ('w','Workspace','workspace',1);
    INSERT INTO projects (id,workspace_id,name,key,created_at,updated_at) VALUES ('p','w','Project','P',1,1);
    INSERT INTO feedback_sources (id,token_hash,workspace_id,project_id,name,description,allowed_origins,created_by,created_at) VALUES
      ('absent','absent-token-hash','w','p','No origins configured','Existing description',NULL,'u',1),
      ('empty','empty-token-hash','w','p','Empty origin list','','[]','u',2);
  `)
  const ctx: ServiceCtx = { db, kv: inMemoryKV(), r2: inMemoryR2(), role: 'owner', userId: 'u', workspaceId: 'w' }
  return { ctx, sqlite }
}

const decodeSubmission = Schema.decodeEffect(coreReplyCodec(ApiSubmittedFeedback))
const SourceReply = Schema.TaggedStruct('Success', { success: Schema.Unknown })
const readSourceReply = Schema.decodeEffect(Schema.fromJsonString(SourceReply))

const ORIGIN = 'https://client.example'

describe('feedback absence at the Core boundary', () => {
  test('omits unconfigured origins, preserves a configured empty list, and does not reveal hashes', async () => {
    const { ctx } = seed()
    const sources = await runTestEffect(listFeedbackSources(ctx, { projectId: 'p' }))
    const reply = coreReply('apiListFeedbackSources', ApiResults.apiListFeedbackSources, Effect.succeed(sources))
    const json = await runTestEffect(reply)
    const { success } = await runTestEffect(readSourceReply(json))

    expect(success).toStrictEqual([
      {
        id: 'empty',
        name: 'Empty origin list',
        description: '',
        allowedOrigins: [],
        isActive: true,
        tokenPreview: 'empty-token-…',
        createdAt: 2,
      },
      {
        id: 'absent',
        name: 'No origins configured',
        description: 'Existing description',
        isActive: true,
        tokenPreview: 'absent-token…',
        createdAt: 1,
      },
    ])
  })

  test('clears description only on request, leaving an empty string and omission distinct', async () => {
    const { ctx, sqlite } = seed()
    const row = sqlite.prepare("SELECT name, description FROM feedback_sources WHERE id = 'absent'")
    await runTestEffect(updateFeedbackSource(ctx, { sourceId: 'absent', name: 'Renamed' }))

    expect(row.get()).toMatchObject({ name: 'Renamed', description: 'Existing description' })

    await runTestEffect(updateFeedbackSource(ctx, { sourceId: 'absent', description: '' }))

    expect(row.get()).toMatchObject({ name: 'Renamed', description: '' })

    await runTestEffect(updateFeedbackSource(ctx, { sourceId: 'absent', clearDescription: true }))

    expect(row.get()?.description).toBeNull()

    const sources = await runTestEffect(listFeedbackSources(ctx, { projectId: 'p' }))

    expect(sources.find(({ id }) => id === 'absent')).not.toHaveProperty('description')
  })

  test('rejects contradictory description updates without changing the stored value', async () => {
    const { ctx, sqlite } = seed()

    await expect(
      runTestEffect(
        updateFeedbackSource(ctx, { sourceId: 'absent', description: 'Not written', clearDescription: true }),
      ),
    ).rejects.toThrow('Validation failed')

    const row = sqlite.prepare("SELECT description FROM feedback_sources WHERE id = 'absent'")

    expect(row.get()?.description).toBe('Existing description')
  })
})

describe('stored feedback source origins', () => {
  test.each(['[', 'null', '', '[42]'])(
    'rejects corrupt saved origins in administration and submission without Origin: %j',
    async (stored) => {
      const { ctx, sqlite } = seed()
      const token = 'malformed-source-token'
      const hash = await runTestEffect(hashFeedbackToken(token))
      sqlite
        .prepare("UPDATE feedback_sources SET token_hash = ?, allowed_origins = ? WHERE id = 'absent'")
        .run(hash, stored)

      await expect(runTestEffect(listFeedbackSources(ctx, { projectId: 'p' }))).rejects.toBeInstanceOf(
        Schema.SchemaError,
      )
      await expect(runTestEffect(getFeedbackSource(ctx, { sourceId: 'absent' }))).rejects.toBeInstanceOf(
        Schema.SchemaError,
      )

      const submission = submitFeedback(ctx.db, { token, body: { body: 'Do not store' } })

      await expect(runTestEffect(submission)).rejects.toBeInstanceOf(Schema.SchemaError)
      expect(sqlite.prepare('SELECT COUNT(*) AS count FROM feedback').get()?.count).toBe(0)
    },
  )

  test('sets a CORS result for an allowed origin only, without blocking anonymous submissions', async () => {
    const { ctx, sqlite } = seed()
    const allowedToken = 'allowed-token'
    const absentToken = 'absent-token'
    const emptyToken = 'empty-token'
    const updateSource = sqlite.prepare('UPDATE feedback_sources SET token_hash = ?, allowed_origins = ? WHERE id = ?')
    updateSource.run(await runTestEffect(hashFeedbackToken(allowedToken)), JSON.stringify([ORIGIN]), 'absent')
    sqlite
      .prepare(
        'INSERT INTO feedback_sources (id,token_hash,workspace_id,project_id,name,created_by,created_at) VALUES (?,?,?,?,?,?,?)',
      )
      .run('server', await runTestEffect(hashFeedbackToken(absentToken)), 'w', 'p', 'Server only', 'u', 3)
    sqlite
      .prepare("UPDATE feedback_sources SET token_hash = ? WHERE id = 'empty'")
      .run(await runTestEffect(hashFeedbackToken(emptyToken)))

    const submit = async (token: string, origin?: string): Promise<typeof ApiSubmittedFeedback.Type> => {
      const submission = submitFeedback(ctx.db, { token, body: { body: 'Simple submission' }, origin })
      const reply = await runTestEffect(coreReply('apiSubmitFeedback', ApiSubmittedFeedback, submission))
      const decoded = await runTestEffect(decodeSubmission(reply))
      return Result.getOrThrow(decoded)
    }

    await expect(submit(allowedToken, ORIGIN)).resolves.toMatchObject({ corsAllowOrigin: ORIGIN })

    const withoutAllowedOrigin = [
      await submit(allowedToken, 'https://other.example'),
      await submit(allowedToken),
      await submit(absentToken, ORIGIN),
      await submit(emptyToken, ORIGIN),
    ]
    const corsFields = withoutAllowedOrigin.map((reply) => Object.hasOwn(reply, 'corsAllowOrigin'))

    expect(corsFields).toStrictEqual([false, false, false, false])
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM feedback WHERE submitter_label IS NULL').get()?.count).toBe(5)
  })
})
