import { onTestFinished, describe, expect, test, vi } from 'vite-plus/test'

import { ForbiddenError, NotFoundError, ValidationError } from '#commands/errors.ts'
import { setAttachmentReviewStatus } from '#commands/files.ts'
import { updateIssue } from '#commands/issues.ts'
import type { ServiceCtx } from '#commands/types.ts'
import { findAttachment, listIssueReviewTargets } from '#services/files.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestCrypto } from '#tests/run-crypto.ts'
import { runTestEffect, runInOrder } from '#tests/run-effect.ts'
import { sqliteRowFields } from '#tests/sqlite-records.ts'
import { inMemoryKV, inMemoryR2 } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

const fixture = function fixture(): ReturnType<typeof createTestDatabase> & {
  ctx: ServiceCtx
  set: (attachmentId: string, status: unknown, issueId?: string) => Promise<{ ok: true }>
} {
  const database = createTestDatabase()
  onTestFinished(database.close)
  database.sqlite.exec(`
    INSERT INTO users (id,email,name,created_at) VALUES ('u','u@example.test','User',1);
    INSERT INTO workspaces (id,name,slug,created_at) VALUES ('w','Workspace','workspace',1),('other','Other','other',1);
    INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('w','u','member',1);
    INSERT INTO projects (id,workspace_id,name,key,created_at,updated_at) VALUES
      ('p','w','Visible','VIS',1,1),('hidden','w','Hidden','HID',1,1),('other','other','Other','OTH',1,1);
    INSERT INTO issues (id,workspace_id,project_id,number,title,status,priority,created_by_id,created_at,updated_at) VALUES
      ('i','w','p',1,'Issue','backlog','medium','u',1,1),('sibling','w','p',2,'Sibling','backlog','medium','u',1,1),
      ('hidden','w','hidden',1,'Hidden','backlog','medium','u',1,1),('other','other','other',1,'Other','backlog','medium','u',1,1);
    INSERT INTO user_groups (id,workspace_id,name,created_at) VALUES ('g','w','Group',1);
    INSERT INTO user_group_members (group_id,user_id,added_by,added_at) VALUES ('g','u','u',1);
    INSERT INTO group_project_grants (group_id,project_id,role) VALUES ('g','p','member');
    INSERT INTO attachments (id,workspace_id,kind,r2_key,filename,content_type,size,url,entity_type,entity_id,created_by_id,created_at) VALUES
      ('a','w','file','w/a','a.pdf','application/pdf',1,NULL,'issue','i','u',1),
      ('b','w','url','','Design','',0,'https://example.test','issue','i','u',1),
      ('wiki','w','wiki_ref','','Wiki','',0,NULL,'issue','i','u',1),
      ('page','w','file','w/page','page.pdf','application/pdf',1,NULL,'wiki_page','i','u',1),
      ('orphan','w','file','w/orphan','orphan.pdf','application/pdf',1,NULL,'issue','missing','u',1),
      ('hidden','w','file','w/hidden','hidden.pdf','application/pdf',1,NULL,'issue','hidden','u',1),
      ('other','other','file','other/a','other.pdf','application/pdf',1,NULL,'issue','other','u',1);
  `)
  const ctx: ServiceCtx = {
    db: database.db,
    kv: inMemoryKV(),
    r2: inMemoryR2(),
    workspaceId: 'w',
    userId: 'u',
    role: 'member',
  }
  const set = async (attachmentId: string, status: unknown, issueId = 'i'): Promise<{ ok: true }> =>
    setAttachmentReviewStatus(ctx, { issueId, attachmentId, status })
  return { ...database, ctx, set }
}

describe('issue attachment review target storage and authorization', () => {
  test('defaults existing metadata to null and persists every review state, then removes selection', async () => {
    expect.hasAssertions()
    const testFixture = fixture()
    const attachment = await runTestEffect(findAttachment(testFixture.db, 'w', { id: 'a' }))
    expect(attachment?.reviewStatus).toBeNull()
    // oxlint-disable-next-line unicorn/no-null -- Clearing review selection uses the nullable review status contract.
    await runInOrder(['fixing', 'in_review', 'changes_requested', 'done', null], async (status): Promise<void> => {
      await expect(testFixture.set('a', status)).resolves.toStrictEqual({ ok: true })
      await expect(runTestEffect(findAttachment(testFixture.db, 'w', { id: 'a' }))).resolves.toMatchObject({
        reviewStatus: status,
      })
    })
    await expect(runTestEffect(listIssueReviewTargets(testFixture.db, 'w', ['i']))).resolves.toStrictEqual(new Map())
  })

  test('includes selected file and URL targets only and prioritizes in-review before creation/id order', async () => {
    const testFixture = fixture()
    await testFixture.set('a', 'fixing')
    await testFixture.set('b', 'in_review')
    await expect(
      runTestEffect(listIssueReviewTargets(testFixture.db, 'w', ['i', 'other', 'missing'])),
    ).resolves.toStrictEqual(
      new Map([
        [
          'i',
          [
            { id: 'b', kind: 'url', filename: 'Design', url: 'https://example.test', status: 'in_review' },
            // oxlint-disable-next-line unicorn/no-null -- This attachment does not reference an external URL.
            { id: 'a', kind: 'file', filename: 'a.pdf', url: null, status: 'fixing' },
          ],
        ],
      ]),
    )
    await testFixture.set('b', 'done')
    const result = await runTestEffect(listIssueReviewTargets(testFixture.db, 'w', ['i']))
    expect(result.get('i')?.map((target) => target.id)).toStrictEqual(['a', 'b'])
  })

  test.each([
    ['wiki', 'i'],
    ['page', 'i'],
    ['a', 'sibling'],
    ['orphan', 'missing'],
    ['other', 'other'],
    ['hidden', 'hidden'],
  ])('rejects ineligible or unowned target %s on %s without changing selection', async (attachmentId, issueId) => {
    const testFixture = fixture()
    await expect(testFixture.set(attachmentId, 'fixing', issueId)).rejects.toBeInstanceOf(NotFoundError)
    expect(
      sqliteRowFields(
        testFixture.sqlite.prepare('SELECT COUNT(*) AS n FROM attachments WHERE review_status IS NOT NULL').get(),
      ),
    ).toStrictEqual({
      n: 0,
    })
  })

  test('rejects archived project mutations even for workspace admins', async () => {
    const testFixture = fixture()
    testFixture.ctx.role = 'owner'
    testFixture.sqlite.exec("UPDATE projects SET archived_at=2 WHERE id='p'")
    await expect(testFixture.set('a', 'fixing')).rejects.toBeInstanceOf(NotFoundError)
    const attachment = await runTestEffect(findAttachment(testFixture.db, 'w', { id: 'a' }))
    expect(attachment?.reviewStatus).toBeNull()
  })

  test('rechecks current grants and forbids project viewers', async () => {
    const testFixture = fixture()
    testFixture.sqlite.exec("UPDATE group_project_grants SET role='viewer'")
    await expect(testFixture.set('a', 'fixing')).rejects.toBeInstanceOf(ForbiddenError)
    testFixture.sqlite.exec('DELETE FROM group_project_grants')
    await expect(testFixture.set('a', 'fixing')).rejects.toBeInstanceOf(NotFoundError)
  })

  test('rejects malformed review states and enforces storage eligibility', async () => {
    const testFixture = fixture()
    await expect(testFixture.set('a', 'review')).rejects.toBeInstanceOf(ValidationError)
    const reviewStatusConstraint = 'CHECK constraint failed: review_status'
    expect(() => {
      testFixture.sqlite.exec("UPDATE attachments SET review_status='fixing' WHERE id='wiki'")
    }).toThrow(reviewStatusConstraint)
    expect(() => {
      testFixture.sqlite.exec("UPDATE attachments SET review_status='fixing' WHERE id='page'")
    }).toThrow(reviewStatusConstraint)
    expect(() => {
      testFixture.sqlite.exec("UPDATE attachments SET review_status='review' WHERE id='a'")
    }).toThrow(reviewStatusConstraint)
  })
})

describe('issue lifecycle and review synchronization', () => {
  test.each([
    ['done', 'done'],
    // oxlint-disable-next-line unicorn/no-null -- Cancelling the owning issue clears its stored review status to SQL NULL.
    ['cancelled', null],
  ] as const)('synchronizes selected targets when their owning issue becomes %s', async (status, expected) => {
    const testFixture = fixture()
    await testFixture.set('a', 'in_review')
    await testFixture.set('b', 'changes_requested')
    testFixture.sqlite.exec(`
    INSERT INTO attachments (id,workspace_id,kind,r2_key,filename,content_type,size,entity_type,entity_id,created_by_id,created_at,review_status) VALUES
      ('sibling-target','w','file','w/sibling','sibling.pdf','application/pdf',1,'issue','sibling','u',1,'fixing');
    UPDATE attachments SET review_status='fixing' WHERE id='other';
  `)
    const attachmentCount = testFixture.sqlite.prepare('SELECT COUNT(*) AS n FROM attachments').get()
    await runTestCrypto(updateIssue(testFixture.ctx, 'i', { status }))
    const selected = await Promise.all(
      ['a', 'b'].map(async (id) => runTestEffect(findAttachment(testFixture.db, 'w', { id }))),
    )
    expect(selected).toMatchObject([{ reviewStatus: expected }, { reviewStatus: expected }])
    const attachment = await runTestEffect(findAttachment(testFixture.db, 'w', { id: 'wiki' }))
    expect(attachment?.reviewStatus).toBeNull()
    const unrelated = await Promise.all([
      runTestEffect(findAttachment(testFixture.db, 'w', { id: 'sibling-target' })),
      runTestEffect(findAttachment(testFixture.db, 'other', { id: 'other' })),
    ])
    expect(unrelated).toMatchObject([{ reviewStatus: 'fixing' }, { reviewStatus: 'fixing' }])
    expect(testFixture.sqlite.prepare('SELECT COUNT(*) AS n FROM attachments').get()).toStrictEqual(attachmentCount)
    await runTestCrypto(updateIssue(testFixture.ctx, 'i', { status: 'todo' }))
    await expect(runTestEffect(findAttachment(testFixture.db, 'w', { id: 'a' }))).resolves.toMatchObject({
      reviewStatus: expected,
    })
  })

  test('closes review targets for custom done categories but leaves open status updates alone', async () => {
    const testFixture = fixture()
    const statusId = await runTestEffect(fixtureUuid)
    testFixture.sqlite
      .prepare(
        "INSERT INTO task_statuses (id,workspace_id,key,name,category,position,is_default) VALUES (?,'w','shipped','Shipped','done',0,0)",
      )
      .run(statusId)
    await testFixture.set('a', 'in_review')
    await runTestCrypto(updateIssue(testFixture.ctx, 'i', { status: 'in_progress' }))
    await expect(runTestEffect(findAttachment(testFixture.db, 'w', { id: 'a' }))).resolves.toMatchObject({
      reviewStatus: 'in_review',
    })
    await runTestCrypto(updateIssue(testFixture.ctx, 'i', { statusId }))
    await expect(runTestEffect(findAttachment(testFixture.db, 'w', { id: 'a' }))).resolves.toMatchObject({
      reviewStatus: 'done',
    })
  })

  test('reads authorized targets with two binds regardless of issue count and ignores duplicate IDs', async () => {
    const testFixture = fixture()
    await testFixture.set('a', 'fixing')
    const bindings: number[] = []
    const prepare = testFixture.db.prepare.bind(testFixture.db)
    vi.spyOn(testFixture.db, 'prepare').mockImplementation((sql) => {
      const statement = prepare(sql)
      const bind = statement.bind.bind(statement)
      vi.spyOn(statement, 'bind').mockImplementation((...values) => {
        bindings.push(values.length)
        return bind(...values)
      })
      return statement
    })
    const ids = [...Array.from({ length: 205 }, (_value, index) => `missing-${index}`), 'i', 'i']
    const result = await runTestEffect(listIssueReviewTargets(testFixture.db, 'w', ids))
    expect(result.get('i')).toHaveLength(1)
    expect(bindings).toStrictEqual([2])
    await expect(runTestEffect(listIssueReviewTargets(testFixture.db, 'w', []))).resolves.toStrictEqual(new Map())
    expect(bindings).toStrictEqual([2])
  })
})
