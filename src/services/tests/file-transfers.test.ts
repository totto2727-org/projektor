import { Iterable, Function } from 'effect'
import type { MockInstance } from 'vite-plus/test'
import { onTestFinished, describe, expect, test, vi } from 'vite-plus/test'

import {
  createLinkAttachment,
  deleteStoredAttachment,
  getStoredAttachment,
  MAX_UPLOAD_SIZE,
  storageQuotaBytes,
  uploadStoredAttachment,
} from '#commands/files.ts'
import type { ServiceCtx } from '#commands/types.ts'
import { inMemoryKV, inMemoryR2 } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

const fixture = function fixture(): ReturnType<typeof createTestDatabase> & {
  ctx: ServiceCtx
  file: File
  write: R2Bucket['put']
  put: MockInstance<R2Bucket['put']>
  get: MockInstance<R2Bucket['get']>
  remove: MockInstance<R2Bucket['delete']>
} {
  const database = createTestDatabase()
  onTestFinished(database.close)
  database.sqlite.exec(`
    INSERT INTO users (id,email,name,created_at) VALUES ('u1','one@example.test','One',1);
    INSERT INTO workspaces (id,name,slug,created_at) VALUES ('w1','One','one',1),('w2','Two','two',1);
    INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('w1','u1','owner',1);
    INSERT INTO projects (id,workspace_id,name,key,created_at,updated_at,archived_at) VALUES
      ('p1','w1','Archived','ONE',1,1,2);
    INSERT INTO issues (id,workspace_id,project_id,number,title,status,priority,created_by_id,created_at,updated_at)
      VALUES ('i1','w1','p1',1,'Issue','backlog','medium','u1',1,1);
  `)
  const r2 = inMemoryR2()
  const write = r2.put.bind(r2)
  const put = vi.spyOn(r2, 'put')
  const get = vi.spyOn(r2, 'get')
  const remove = vi.spyOn(r2, 'delete')
  const ctx: ServiceCtx = {
    db: database.db,
    kv: inMemoryKV(),
    r2,
    workspaceId: 'w1',
    userId: 'u1',
    role: 'owner',
  }
  const file = new File([new Uint8Array([0, 255, 7, 128])], 'diagram.png', { type: 'image/png' })
  return { ...database, ctx, write, put, get, remove, file }
}
const input = (file: File, entityId = 'i1'): { file: File; entityType: 'issue'; entityId: string } => ({
  file,
  entityType: 'issue' as const,
  entityId,
})

describe('shared file transfer commands over migrated SQLite and bounded R2', () => {
  test('accepts only one concurrent upload when both preflights see the same remaining quota', async () => {
    const testFixture = fixture()
    const first = Promise.withResolvers<string>()
    const second = Promise.withResolvers<string>()
    const original = testFixture.write
    testFixture.put
      .mockImplementationOnce(async (...args) => {
        const object = await original(...args)
        first.resolve(args[0])
        await second.promise
        return object
      })
      .mockImplementationOnce(async (...args) => {
        const object = await original(...args)
        second.resolve(args[0])
        await first.promise
        return object
      })
    const results = await Promise.allSettled([
      uploadStoredAttachment(testFixture.ctx, input(testFixture.file), 4),
      uploadStoredAttachment(testFixture.ctx, input(testFixture.file), 4),
    ])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { kind: 'payload_too_large' },
    })
    expect(testFixture.sqlite.prepare('SELECT COUNT(*) AS n, SUM(size) AS total FROM attachments').get()).toMatchObject(
      {
        n: 1,
        total: 4,
      },
    )
    await expect(testFixture.ctx.r2.list()).resolves.toHaveProperty('objects.length', 1)
    expect(testFixture.remove).toHaveBeenCalledOnce()
  })

  test('streams upload bytes without materializing the File as an ArrayBuffer', async () => {
    const testFixture = fixture()
    const buffer = vi.spyOn(testFixture.file, 'arrayBuffer')
    await uploadStoredAttachment(testFixture.ctx, input(testFixture.file))
    expect(buffer).not.toHaveBeenCalled()
    const listing = await testFixture.ctx.r2.list()
    const object = await testFixture.ctx.r2.get(listing.objects[0].key)
    await expect(object?.arrayBuffer()).resolves.toStrictEqual(new Uint8Array([0, 255, 7, 128]).buffer)
  })

  test('uploads exact bytes and metadata, reads archived-owner bytes, then deletes both stores', async () => {
    const testFixture = fixture()
    const uploaded = await uploadStoredAttachment(testFixture.ctx, input(testFixture.file))
    const row = testFixture.sqlite
      .prepare("SELECT * FROM attachments WHERE entity_id = 'i1' AND typeof(id) = 'text'")
      .get()
    expect(uploaded).toStrictEqual({
      contentType: 'image/png',
      filename: 'diagram.png',
      id: row?.id,
      size: 4,
    })
    expect(row).toMatchObject({ created_by_id: 'u1', entity_id: 'i1', size: 4, workspace_id: 'w1' })
    expect(testFixture.put).toHaveBeenCalledWith(expect.stringMatching(/^w1\//u), expect.any(ReadableStream), {
      httpMetadata: { contentType: 'image/png' },
    })
    const listing = await testFixture.ctx.r2.list()
    const bodies = await Promise.all(
      listing.objects.map(async ({ key }) => {
        const object = await testFixture.ctx.r2.get(key)
        return object?.arrayBuffer()
      }),
    )
    expect(bodies).toStrictEqual([await testFixture.file.arrayBuffer()])
  })

  test('reads and deletes an archived project owner’s uploaded bytes', async () => {
    const testFixture = fixture()
    const uploaded = await uploadStoredAttachment(testFixture.ctx, input(testFixture.file))
    const stored = await getStoredAttachment(testFixture.ctx, uploaded.id)
    expect(stored).toStrictEqual({
      body: await testFixture.file.arrayBuffer(),
      filename: testFixture.file.name,
      contentType: testFixture.file.type,
    })
    await deleteStoredAttachment(testFixture.ctx, uploaded.id)
    expect(testFixture.sqlite.prepare('SELECT id FROM attachments WHERE id = ?').get(uploaded.id)).toBeUndefined()
    await expect(testFixture.ctx.r2.list()).resolves.toHaveProperty('objects.length', 0)
  })
})

describe('upload policy and compensation', () => {
  test('keeps the API 50 MiB boundary, MIME and quota checks before writing storage', async () => {
    const testFixture = fixture()
    const unsupported = new File(['x'], 'bad.bin', { type: 'application/octet-stream' })
    await expect(uploadStoredAttachment(testFixture.ctx, input(unsupported))).rejects.toMatchObject({
      kind: 'unsupported_media_type',
    })
    const oversized = new File([new Uint8Array(MAX_UPLOAD_SIZE + 1)], 'large.png', { type: 'image/png' })
    await expect(uploadStoredAttachment(testFixture.ctx, input(oversized))).rejects.toMatchObject({
      kind: 'payload_too_large',
    })
    await expect(uploadStoredAttachment(testFixture.ctx, input(testFixture.file), 3)).rejects.toMatchObject({
      kind: 'payload_too_large',
    })
    expect(testFixture.put).not.toHaveBeenCalled()
  })

  test('accepts the exact remaining quota and rejects the next upload', async () => {
    const testFixture = fixture()
    const uploaded = await uploadStoredAttachment(testFixture.ctx, input(testFixture.file), 4)
    expect(uploaded.size).toBe(4)
    await expect(uploadStoredAttachment(testFixture.ctx, input(testFixture.file), 4)).rejects.toMatchObject({
      kind: 'payload_too_large',
    })
    expect(testFixture.put).toHaveBeenCalledOnce()
  })

  test('removes newly stored bytes when metadata insertion fails', async () => {
    const testFixture = fixture()
    testFixture.sqlite.exec(
      "CREATE TRIGGER fail_attachment BEFORE INSERT ON attachments BEGIN SELECT RAISE(ABORT, 'insert failure'); END",
    )
    await expect(uploadStoredAttachment(testFixture.ctx, input(testFixture.file))).rejects.toThrow('insert failure')
    expect(testFixture.put).toHaveBeenCalledOnce()
    expect(testFixture.remove).toHaveBeenCalledOnce()
    await expect(testFixture.ctx.r2.list()).resolves.toHaveProperty('objects.length', 0)
  })

  test.each([
    { role: 'viewer', grant: '', denial: 'not_found' },
    { role: 'member', grant: '', denial: 'not_found' },
    {
      role: 'member',
      grant: `
    INSERT INTO user_groups (id,workspace_id,name,created_at) VALUES ('g1','w1','Readers',1);
    INSERT INTO user_group_members (group_id,user_id,added_by,added_at) VALUES ('g1','u1','u1',1);
    INSERT INTO group_project_grants (group_id,project_id,role) VALUES ('g1','p1','viewer');
  `,
      denial: 'forbidden',
    },
  ] as const)('rejects $role uploads with $denial before storing bytes', async ({ role, grant, denial }) => {
    const testFixture = fixture()
    testFixture.ctx.role = role
    testFixture.sqlite.exec(grant)
    await expect(uploadStoredAttachment(testFixture.ctx, input(testFixture.file))).rejects.toMatchObject({
      kind: denial,
    })
    await expect(testFixture.ctx.r2.list()).resolves.toHaveProperty('objects.length', 0)
    expect(testFixture.put).not.toHaveBeenCalled()
    expect(testFixture.remove).not.toHaveBeenCalled()
  })
})

describe('attachment access control', () => {
  test.each([
    ['w2', 'owner'],
    ['w1', 'member'],
  ] as const)('requires tenant scope and visibility for %s %s', async (workspaceId, role) => {
    const testFixture = fixture()
    const uploaded = await uploadStoredAttachment(testFixture.ctx, input(testFixture.file))
    testFixture.ctx.workspaceId = workspaceId
    testFixture.ctx.role = role
    await expect(getStoredAttachment(testFixture.ctx, uploaded.id)).rejects.toMatchObject({ kind: 'not_found' })
    await expect(deleteStoredAttachment(testFixture.ctx, uploaded.id)).rejects.toMatchObject({ kind: 'not_found' })
    expect(testFixture.get).not.toHaveBeenCalled()
    expect(testFixture.remove).not.toHaveBeenCalled()
    await expect(testFixture.ctx.r2.list()).resolves.toHaveProperty('objects.length', 1)
  })

  test('reads with a viewer grant and deletes with a member grant', async () => {
    const testFixture = fixture()
    const uploaded = await uploadStoredAttachment(testFixture.ctx, input(testFixture.file))
    testFixture.ctx.role = 'member'
    testFixture.sqlite.exec(`
    INSERT INTO user_groups (id,workspace_id,name,created_at) VALUES ('g1','w1','Readers',1);
    INSERT INTO user_group_members (group_id,user_id,added_by,added_at) VALUES ('g1','u1','u1',1);
    INSERT INTO group_project_grants (group_id,project_id,role) VALUES ('g1','p1','viewer');
  `)
    await expect(getStoredAttachment(testFixture.ctx, uploaded.id)).resolves.not.toBeNull()
    await expect(deleteStoredAttachment(testFixture.ctx, uploaded.id)).rejects.toMatchObject({ kind: 'forbidden' })
    await expect(testFixture.ctx.r2.list()).resolves.toHaveProperty('objects.length', 1)
    testFixture.sqlite.exec("UPDATE group_project_grants SET role = 'member' WHERE group_id = 'g1'")
    testFixture.ctx.role = 'viewer'
    await deleteStoredAttachment(testFixture.ctx, uploaded.id)
    await expect(testFixture.ctx.r2.list()).resolves.toHaveProperty('objects.length', 0)
  })

  test('preserves free-floating entity compatibility and null-project wiki uploads', async () => {
    const testFixture = fixture()
    testFixture.ctx.role = 'member'
    const orphan = await uploadStoredAttachment(testFixture.ctx, input(testFixture.file, 'missing-owner'))
    await expect(getStoredAttachment(testFixture.ctx, orphan.id)).resolves.not.toBeNull()
    testFixture.sqlite.exec(`INSERT INTO wiki_pages
    (id,workspace_id,slug,title,created_by_id,updated_by_id,created_at,updated_at)
    VALUES ('page','w1','page','Page','u1','u1',1,1)`)
    const page = await uploadStoredAttachment(testFixture.ctx, {
      file: testFixture.file,
      entityType: 'wiki_page',
      entityId: 'page',
    })
    await expect(getStoredAttachment(testFixture.ctx, page.id)).resolves.not.toBeNull()
  })

  test('returns null for missing objects and skips R2 deletion for non-file metadata', async () => {
    const testFixture = fixture()
    const uploaded = await uploadStoredAttachment(testFixture.ctx, input(testFixture.file))
    const listing = await testFixture.ctx.r2.list()
    await testFixture.ctx.r2.delete(listing.objects.map(({ key }) => key))
    testFixture.remove.mockClear()
    await expect(getStoredAttachment(testFixture.ctx, uploaded.id)).resolves.toBeNull()
    const link = await createLinkAttachment(testFixture.ctx, {
      kind: 'url',
      entityType: 'issue',
      entityId: 'i1',
      url: 'https://example.test',
    })
    await deleteStoredAttachment(testFixture.ctx, link.id)
    expect(testFixture.remove).not.toHaveBeenCalled()
  })
})

describe('storage deletion and recovery', () => {
  test('retains metadata and quota accounting when storage deletion fails, then permits retry', async () => {
    const testFixture = fixture()
    const uploaded = await uploadStoredAttachment(testFixture.ctx, input(testFixture.file))
    testFixture.remove.mockRejectedValueOnce(new DOMException('R2 unavailable', 'NetworkError'))
    await expect(deleteStoredAttachment(testFixture.ctx, uploaded.id)).rejects.toThrow('R2 unavailable')
    expect(
      testFixture.sqlite.prepare('SELECT r2_key,size FROM attachments WHERE id = ?').get(uploaded.id),
    ).toMatchObject({
      size: 4,
    })
    await expect(testFixture.ctx.r2.list()).resolves.toHaveProperty('objects.length', 1)
    await deleteStoredAttachment(testFixture.ctx, uploaded.id)
    expect(testFixture.sqlite.prepare('SELECT id FROM attachments WHERE id = ?').get(uploaded.id)).toBeUndefined()
    await expect(testFixture.ctx.r2.list()).resolves.toHaveProperty('objects.length', 0)
  })

  test('preserves the metadata error when compensation also fails', async () => {
    const testFixture = fixture()
    testFixture.sqlite.exec(
      "CREATE TRIGGER fail_attachment BEFORE INSERT ON attachments BEGIN SELECT RAISE(ABORT, 'original insert failure'); END",
    )
    testFixture.remove.mockRejectedValueOnce(new DOMException('cleanup failure', 'NetworkError'))
    const log = vi.spyOn(console, 'error').mockImplementation(Function.constVoid)
    try {
      await expect(uploadStoredAttachment(testFixture.ctx, input(testFixture.file))).rejects.toThrow(
        'original insert failure',
      )
      const workspaceKey: unknown = expect.stringMatching(/^w1\//u)
      expect(log).toHaveBeenCalledWith(
        'uploadStoredAttachment: compensation failed',
        expect.objectContaining({ r2Key: workspaceKey }),
      )
    } finally {
      log.mockRestore()
    }
  })

  test('uses finite positive configured quota or the unchanged default', () => {
    expect.hasAssertions()
    Iterable.forEach([undefined, '', '0', '-1', 'invalid', 'Infinity'], (value) => {
      expect(storageQuotaBytes({ STORAGE_QUOTA_BYTES: value })).toBe(1024 * 1024 * 1024)
    })
    expect(storageQuotaBytes({ STORAGE_QUOTA_BYTES: '4' })).toBe(4)
  })
})
