import { Predicate } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { runInOrder } from '#tests/run-effect.ts'
import { actionFixture, formData, planningIds } from '@/features/planning/action-test-fixture.ts'

const actions = await import('./actions.ts')
const timestamp: unknown = expect.any(Number)
const feedbackToken: unknown = expect.stringMatching(/^fbk_/u)
const scope = { workspaceSlug: 'alpha', projectId: planningIds.project }
const fixture = function fixture(origin = 'https://front.example'): ReturnType<typeof actionFixture> {
  const testFixture = actionFixture(undefined, origin)
  testFixture.sqlite.exec(`
    INSERT INTO projects (id,workspace_id,name,key,slug,created_at,updated_at) VALUES ('${scope.projectId}','w1','Feedback','FEED','feedback',1,1);
    INSERT INTO feedback_sources (id,token_hash,workspace_id,project_id,name,created_by,created_at) VALUES ('source','initial-hash','w1','${scope.projectId}','Existing','u1',1);
    INSERT INTO feedback (id,source_id,workspace_id,project_id,body,created_at) VALUES
      ('feedback','source','w1','${scope.projectId}','Please improve search',1),
      ('feedback2','source','w1','${scope.projectId}','Please improve navigation',1);
  `)
  return testFixture
}

describe('feedback concrete ServerFn shared commands', () => {
  test('parses original origins form and persists only known source configuration fields', async () => {
    const testFixture = fixture()
    const result = await testFixture.invoke(
      actions.createFeedbackSource,
      // oxlint-disable-next-line unicorn/no-null -- Native form actions receive null as their initial state.
      null,
      formData({
        ...scope,
        name: ' Customers ',
        description: ' Notes ',
        origins: 'https://one.test\nhttps://two.test, ',
      }),
    )
    const source = testFixture.sqlite
      .prepare("SELECT id,name,description,allowed_origins,created_by FROM feedback_sources WHERE name='Customers'")
      .get()
    assert(Predicate.isString(source?.id), 'Expected a persisted source ID.')
    expect(result).toStrictEqual({ ok: true, value: { id: source.id, token: feedbackToken } })
    expect(source).toMatchObject({
      name: 'Customers',
      description: 'Notes',
      allowed_origins: '["https://one.test","https://two.test"]',
      created_by: 'u1',
    })
    expect(testFixture.invalidated).toHaveBeenCalledOnce()
    expect(testFixture.transport).not.toHaveBeenCalled()
  })

  test('rejects an inaccessible explicit project before mutation', async () => {
    const testFixture = fixture()
    await expect(
      testFixture.invoke(actions.markFeedbackReviewed, { ...scope, projectId: 'foreign', feedbackId: 'feedback' }),
    ).resolves.toMatchObject({ ok: false, status: 404 })
    expect(testFixture.sqlite.prepare("SELECT status FROM feedback WHERE id='feedback'").get()?.status).toBe('new')
    expect(testFixture.transport).not.toHaveBeenCalled()
  })

  test('rejects cross-origin Feedback mutations before backend work', async () => {
    const testFixture = fixture('https://attacker.test')
    await expect(
      testFixture.invoke(actions.markFeedbackReviewed, { ...scope, feedbackId: 'feedback' }),
    ).resolves.toMatchObject({
      ok: false,
      status: 403,
    })
    expect(testFixture.sqlite.prepare("SELECT status FROM feedback WHERE id='feedback'").get()?.status).toBe('new')
    expect(testFixture.invalidated).toHaveBeenCalledOnce()
    expect(testFixture.transport).not.toHaveBeenCalled()
  })

  test('rejects empty/oversized selections and origins using actual schemas', async () => {
    expect.hasAssertions()
    const testFixture = fixture()
    await runInOrder(
      [[], Array.from({ length: 501 }, (_value, index) => String(index))],
      async (feedbackIds): Promise<void> => {
        await expect(
          testFixture.invoke(actions.markSelectedFeedbackReviewed, { ...scope, feedbackIds }),
        ).rejects.toHaveProperty('_tag', 'SchemaError')
      },
    )
    const origins = 'x'.repeat(2001)
    await expect(
      testFixture.invoke(
        actions.createFeedbackSource,
        // oxlint-disable-next-line unicorn/no-null -- Native form actions receive null as their initial state.
        null,
        formData({ ...scope, name: 'Source', description: '', origins }),
      ),
    ).rejects.toHaveProperty('_tag', 'SchemaError')
    expect(testFixture.transport).not.toHaveBeenCalled()
  })
})

describe('feedback source lifecycle and feedback mutations', () => {
  test('updates, rotates and revokes a real scoped feedback source', async () => {
    const testFixture = fixture()
    const reference = { ...scope, sourceId: 'source' }
    const disabled = await testFixture.invoke(actions.setFeedbackSourceActive, { ...reference, active: false })
    expect({
      result: disabled,
      active: testFixture.sqlite.prepare("SELECT is_active FROM feedback_sources WHERE id='source'").get()?.is_active,
    }).toStrictEqual({ result: { ok: true, value: { ok: true } }, active: 0 })
    const rotated = await testFixture.invoke(actions.rotateFeedbackSourceToken, reference)
    expect({
      result: rotated,
      unchanged:
        testFixture.sqlite.prepare("SELECT token_hash FROM feedback_sources WHERE id='source'").get()?.token_hash ===
        'initial-hash',
    }).toMatchObject({ result: { ok: true, value: { token: feedbackToken } }, unchanged: false })
    const revoked = await testFixture.invoke(actions.revokeFeedbackSource, reference)
    const revokedAt = testFixture.sqlite
      .prepare("SELECT revoked_at FROM feedback_sources WHERE id='source'")
      .get()?.revoked_at
    expect({ result: revoked, revokedAt }).toStrictEqual({
      result: { ok: true, value: { ok: true } },
      revokedAt: timestamp,
    })
    await expect(testFixture.invoke(actions.rotateFeedbackSourceToken, reference)).resolves.toMatchObject({
      ok: false,
      status: 409,
    })
    expect(testFixture.transport).not.toHaveBeenCalled()
  })

  test('marks individual and selected feedback reviewed with concrete result counts', async () => {
    const testFixture = fixture()
    await expect(
      testFixture.invoke(actions.markFeedbackReviewed, { ...scope, feedbackId: 'feedback' }),
    ).resolves.toStrictEqual({
      ok: true,
      value: { ok: true },
    })
    expect(testFixture.sqlite.prepare("SELECT status FROM feedback WHERE id='feedback'").get()?.status).toBe('reviewed')
    await expect(
      testFixture.invoke(actions.markSelectedFeedbackReviewed, { ...scope, feedbackIds: ['feedback2'] }),
    ).resolves.toStrictEqual({
      ok: true,
      value: { updated: 1 },
    })
    expect(testFixture.sqlite.prepare("SELECT status FROM feedback WHERE id='feedback2'").get()?.status).toBe(
      'reviewed',
    )
    expect(testFixture.transport).not.toHaveBeenCalled()
  })
})

describe('feedback conversion and authorization', () => {
  test('converts feedback to a real issue and rejects duplicate conversion', async () => {
    const testFixture = fixture()
    const reference = { ...scope, feedbackId: 'feedback' }
    const result = await testFixture.invoke(actions.convertFeedbackToIssue, reference)
    const feedback = testFixture.sqlite.prepare("SELECT status,linked_issue_id FROM feedback WHERE id='feedback'").get()
    assert(Predicate.isString(feedback?.linked_issue_id), 'Expected linked issue ID.')
    expect(feedback.status).toBe('actioned')
    expect(testFixture.sqlite.prepare('SELECT title FROM issues WHERE id=?').get(feedback.linked_issue_id)?.title).toBe(
      'Please improve search',
    )
    expect(result).toMatchObject({ ok: true, value: { id: feedback.linked_issue_id, number: 1 } })
    await expect(testFixture.invoke(actions.convertFeedbackToIssue, reference)).resolves.toMatchObject({
      ok: false,
      status: 409,
    })
    expect(testFixture.transport).not.toHaveBeenCalled()
  })

  test('bulk converts selected feedback into one issue with linked count', async () => {
    const testFixture = fixture()
    const result = await testFixture.invoke(actions.convertSelectedFeedbackToIssue, {
      ...scope,
      feedbackIds: ['feedback', 'feedback2'],
    })
    const issue = testFixture.sqlite.prepare('SELECT id,title FROM issues WHERE project_id=?').get(scope.projectId)
    expect(result).toMatchObject({ ok: true, value: { convertedCount: 2, id: issue?.id, number: 1 } })
    expect(
      testFixture.sqlite
        .prepare("SELECT count(DISTINCT linked_issue_id) AS count FROM feedback WHERE status='actioned'")
        .get()?.count,
    ).toBe(1)
    expect(issue?.title).toBe('2 feedback items')
    expect(testFixture.transport).not.toHaveBeenCalled()
  })

  test('preserves source-admin and feedback project-write authority from shared commands', async () => {
    const testFixture = fixture()
    testFixture.sqlite.exec(
      `UPDATE workspace_members SET role='member' WHERE user_id='u1'; INSERT INTO user_groups (id,workspace_id,name,created_at) VALUES ('g1','w1','Team',1); INSERT INTO user_group_members (group_id,user_id,added_by,added_at) VALUES ('g1','u1','u1',1); INSERT INTO group_project_grants (group_id,project_id,role) VALUES ('g1','${scope.projectId}','viewer');`,
    )
    await expect(
      testFixture.invoke(actions.setFeedbackSourceActive, { ...scope, sourceId: 'source', active: false }),
    ).resolves.toMatchObject({ ok: false, status: 403 })
    await expect(
      testFixture.invoke(actions.markFeedbackReviewed, { ...scope, feedbackId: 'feedback' }),
    ).resolves.toMatchObject({
      ok: false,
      status: 403,
    })
    testFixture.sqlite.exec("UPDATE group_project_grants SET role='member' WHERE group_id='g1'")
    await expect(
      testFixture.invoke(actions.markFeedbackReviewed, { ...scope, feedbackId: 'feedback' }),
    ).resolves.toStrictEqual({
      ok: true,
      value: { ok: true },
    })
    expect(testFixture.transport).not.toHaveBeenCalled()
  })
})
