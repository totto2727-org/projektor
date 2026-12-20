import { describe, expect, onTestFinished, test } from '@effect/vitest'
import { Schema } from 'effect'

import type { ServiceCtx } from '#commands/types.ts'
import { getWorkspaceBrand, updateWorkspaceBrand } from '#commands/workspace-brand.ts'
import { ApiResults } from '#contracts/api-results.ts'
import { coreReply } from '#core/contract.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { inMemoryKV, inMemoryR2 } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

const BrandReply = Schema.TaggedStruct('Success', { success: Schema.Unknown })
const readBrandReply = Schema.decodeEffect(Schema.fromJsonString(BrandReply))

const seed = (): ServiceCtx => {
  const { db, sqlite, close } = createTestDatabase()
  onTestFinished(close)
  sqlite.exec(`
    INSERT INTO workspaces (id,name,slug,created_at,brand) VALUES
      ('w','Workspace','workspace',1,'{"displayName":"Custom","accent":"#123456","fontUrl":null}');
  `)
  return { db, kv: inMemoryKV(), r2: inMemoryR2(), role: 'owner', userId: 'u', workspaceId: 'w' }
}

describe('workspace brand overrides', () => {
  test('omits legacy nulls, preserves omitted fields, and persists explicit clears', async () => {
    const ctx = seed()
    const query = getWorkspaceBrand(ctx, 'workspace')
    const wire = await runTestEffect(coreReply('apiGetWorkspaceBrand', ApiResults.apiGetWorkspaceBrand, query))
    const { success } = await runTestEffect(readBrandReply(wire))

    expect(success).toStrictEqual({ displayName: 'Custom', accent: '#123456' })

    await runTestEffect(updateWorkspaceBrand(ctx, 'workspace', { onAccent: '#ffffff', clear: ['accent'] }))
    const updated = await runTestEffect(getWorkspaceBrand(ctx, 'workspace'))

    expect(updated).toStrictEqual({ displayName: 'Custom', onAccent: '#ffffff' })
  })

  test('rejects contradictory updates without removing the current override', async () => {
    const ctx = seed()

    await expect(
      runTestEffect(updateWorkspaceBrand(ctx, 'workspace', { accent: '#abcdef', clear: ['accent'] })),
    ).rejects.toThrow('Validation failed')

    const current = await runTestEffect(getWorkspaceBrand(ctx, 'workspace'))

    expect(current.accent).toBe('#123456')
  })

  test('does not fabricate a brand record when the workspace is missing', async () => {
    const ctx = { ...seed(), workspaceId: 'missing' }

    await expect(runTestEffect(getWorkspaceBrand(ctx, 'workspace'))).rejects.toThrow('Workspace not found')
    await expect(runTestEffect(updateWorkspaceBrand(ctx, 'workspace', { accent: '#abcdef' }))).rejects.toThrow(
      'Workspace not found',
    )
  })
})
