import { assert, describe, expect, test } from 'vite-plus/test'

/*
 * PROJ-922: deleteIssue must explicitly remove/null every row that references the
 * deleted issue via an FK with ON DELETE CASCADE/SET NULL, since D1 does not guarantee
 * FK enforcement (PROJ-407). Note: `PRAGMA foreign_keys = OFF` is a no-op on
 * D1/Miniflare (it still reads 1), so FK-backed rows are also removed by the database's
 * cascade here — those assertions are end-state checks. The non-FK references (share
 * tokens, R2 objects, FTS) are what this proves; fk-cleanup.node.test.ts guards the rest.
 */
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runInOrder, runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import {
  authHeaders,
  seedAgentLease,
  seedComment,
  seedCustomFieldDef,
  seedCustomFieldValue,
  seedFixture,
  seedIssue,
  seedProject,
} from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { IdResponse, readNativeJson } from './response-json.ts'

const tableCount = async function tableCount(sql: string, ...params: unknown[]): Promise<number> {
  const row = await env.DB.prepare(sql)
    .bind(...params)
    .first<{ n: number }>()
  return row?.n ?? 0
}

const NO_ROWS = 0
const ONE_ROW = 1
const TWO_ROWS = 2
type TableCountCheck = Readonly<[sql: string, expected: number, ...params: unknown[]]>

const expectTableCounts = async function expectTableCounts(checks: Readonly<TableCountCheck[]>): Promise<void> {
  await runInOrder(checks, async ([sql, expected, ...params]): Promise<void> => {
    await expect(tableCount(sql, ...params)).resolves.toBe(expected)
  })
}

type TestData = Readonly<{
  projectId: string
  slug: string
  token: string
  userId: string
  workspaceId: string
}>

const seedTestData = async function seedTestData(): Promise<TestData> {
  const fixture = await seedFixture({ role: 'owner' })
  const { token } = fixture
  const { slug } = fixture.workspace
  const workspaceId = fixture.workspace.id
  const userId = fixture.user.id
  const project = await seedProject(workspaceId)
  const projectId = project.id
  return { projectId, slug, token, userId, workspaceId }
}

const seedLinkedFeedback = async function seedLinkedFeedback(
  { workspaceId, projectId, userId }: Pick<TestData, 'workspaceId' | 'projectId' | 'userId'>,
  issueId: string,
): Promise<string> {
  // Feedback.linked_issue_id (SET NULL) — needs a feedback_sources row first
  const sourceId = await runTestEffect(fixtureUuid)
  await env.DB.prepare(
    `INSERT INTO feedback_sources (id, token_hash, workspace_id, project_id, name, is_active, created_by, created_at)
			 VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
  )
    .bind(sourceId, 'hash', workspaceId, projectId, 'Test source', userId, currentEpochSeconds())
    .run()
  const feedbackId = await runTestEffect(fixtureUuid)
  await env.DB.prepare(
    `INSERT INTO feedback (id, source_id, workspace_id, project_id, status, linked_issue_id, created_at)
			 VALUES (?, ?, ?, ?, 'actioned', ?, ?)`,
  )
    .bind(feedbackId, sourceId, workspaceId, projectId, issueId, currentEpochSeconds())
    .run()

  return feedbackId
}

const seedDeletionDependencies = async function seedDeletionDependencies(): Promise<{
  issueId: string
  otherIssueId: string
  childId: string
  feedbackId: string
  agentSessionId: string
  token: string
  slug: string
}> {
  const { projectId, slug, token, userId, workspaceId } = await seedTestData()
  const { id: issueId } = await seedIssue(workspaceId, projectId, userId)
  const { id: otherIssueId } = await seedIssue(workspaceId, projectId, userId, {
    title: 'Other issue',
  })
  const { id: childId } = await seedIssue(workspaceId, projectId, userId, {
    parentId: issueId,
    title: 'Child issue',
  })

  // Table issue_comments (CASCADE)
  await seedComment(issueId, userId)

  // Table issue_links (CASCADE), both directions
  await env.DB.prepare(
    `INSERT INTO issue_links (id, workspace_id, source_issue_id, target_issue_id, type, created_by_id, created_at)
			 VALUES (?, ?, ?, ?, 'relates_to', ?, ?)`,
  )
    .bind(await runTestEffect(fixtureUuid), workspaceId, issueId, otherIssueId, userId, currentEpochSeconds())
    .run()
  await env.DB.prepare(
    `INSERT INTO issue_links (id, workspace_id, source_issue_id, target_issue_id, type, created_by_id, created_at)
			 VALUES (?, ?, ?, ?, 'relates_to', ?, ?)`,
  )
    .bind(await runTestEffect(fixtureUuid), workspaceId, otherIssueId, issueId, userId, currentEpochSeconds())
    .run()

  // Table custom_field_values (CASCADE)
  const field = await seedCustomFieldDef(workspaceId, { key: 'severity' })
  await seedCustomFieldValue(issueId, field.id, 'high')

  // Table issue_file_claims (CASCADE)
  await env.DB.prepare(
    `INSERT INTO issue_file_claims (id, workspace_id, issue_id, agent_id, path, claimed_at, released_at)
			 VALUES (?, ?, ?, NULL, ?, ?, NULL)`,
  )
    .bind(await runTestEffect(fixtureUuid), workspaceId, issueId, 'src/foo.ts', currentEpochSeconds())
    .run()

  // Table issue_leases (CASCADE) + agent_sessions.issue_id (SET NULL)
  const { agentSessionId } = await seedAgentLease(workspaceId, issueId)

  // Table claim_conflicts (CASCADE on both rejected_issue_id and holding_issue_id)
  await env.DB.prepare(
    `INSERT INTO claim_conflicts (id, workspace_id, path, rejected_issue_id, holding_issue_id, forced, occurred_at)
			 VALUES (?, ?, ?, ?, ?, 0, ?)`,
  )
    .bind(await runTestEffect(fixtureUuid), workspaceId, 'src/bar.ts', issueId, otherIssueId, currentEpochSeconds())
    .run()

  // Table wip_cap_denials (CASCADE)
  await env.DB.prepare(
    `INSERT INTO wip_cap_denials (id, workspace_id, project_id, issue_id, agent_session_id, occurred_at)
			 VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(await runTestEffect(fixtureUuid), workspaceId, projectId, issueId, agentSessionId, currentEpochSeconds())
    .run()

  // Table share_tokens (no FK at all)
  await env.DB.prepare(
    `INSERT INTO share_tokens (id, issue_id, workspace_id, created_by, expires_at, created_at)
			 VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(await runTestEffect(fixtureUuid), issueId, workspaceId, 'someone', 9_999_999_999, 0)
    .run()

  // Table issue_gate_rejections (CASCADE)
  await env.DB.prepare(
    `INSERT INTO issue_gate_rejections (id, workspace_id, issue_id, occurred_at)
			 VALUES (?, ?, ?, ?)`,
  )
    .bind(await runTestEffect(fixtureUuid), workspaceId, issueId, currentEpochSeconds())
    .run()

  const feedbackId = await seedLinkedFeedback({ workspaceId, projectId, userId }, issueId)
  return { issueId, otherIssueId, childId, feedbackId, agentSessionId, token, slug }
}

const uploadIssueAttachment = async function uploadIssueAttachment(
  issueId: string,
  token: string,
  slug: string,
): Promise<string> {
  // Attachments (no physical FK, entity_type/entity_id polymorphic) — a real R2 object
  const form = new FormData()
  form.append('file', new File(['hello'], 'hello.txt', { type: 'text/plain' }))
  form.append('entityType', 'issue')
  form.append('entityId', issueId)
  const uploadRes = await fetchNativeApi('http://localhost/api/files', {
    body: form,
    headers: { Authorization: `Bearer ${token}`, 'X-Workspace-Slug': slug },
    method: 'POST',
  })
  expect(uploadRes.status).toBe(201)
  const { id: attachmentId } = await readNativeJson(uploadRes, IdResponse)
  const result = await env.DB.prepare('SELECT r2_key FROM attachments WHERE id = ?')
    .bind(attachmentId)
    .first<{ r2_key: string }>()
  const r2Key = result?.r2_key
  assert(isNonEmptyText(r2Key), 'Expected the attachment to have an R2 key')
  await expect(env.R2.get(r2Key)).resolves.not.toBeNull()

  return r2Key
}

const expectDetachedReferences = async function expectDetachedReferences(
  agentSessionId: string,
  feedbackId: string,
  childId: string,
): Promise<void> {
  // SET NULL rows: the row survives, the reference is cleared.
  const session = await env.DB.prepare('SELECT issue_id FROM agent_sessions WHERE id = ?')
    .bind(agentSessionId)
    .first<{ issue_id: string | null }>()
  // oxlint-disable-next-line unicorn/no-null -- ON DELETE SET NULL preserves the session row and clears issue_id.
  expect(session).toStrictEqual({ issue_id: null })

  const fb = await env.DB.prepare('SELECT linked_issue_id FROM feedback WHERE id = ?')
    .bind(feedbackId)
    .first<{ linked_issue_id: string | null }>()
  // oxlint-disable-next-line unicorn/no-null -- ON DELETE SET NULL preserves the fb row and clears linked_issue_id.
  expect(fb).toStrictEqual({ linked_issue_id: null })

  const child = await env.DB.prepare('SELECT parent_id FROM issues WHERE id = ?')
    .bind(childId)
    .first<{ parent_id: string | null }>()
  // oxlint-disable-next-line unicorn/no-null -- ON DELETE SET NULL preserves the child row and clears parent_id.
  expect(child).toStrictEqual({ parent_id: null })
}

describe('deleteIssue — dependent row cleanup (PROJ-922)', () => {
  test('removes or nulls every row referencing the deleted issue, and its R2 attachments', async () => {
    const { issueId, otherIssueId, childId, feedbackId, agentSessionId, token, slug } = await seedDeletionDependencies()
    const r2Key = await uploadIssueAttachment(issueId, token, slug)
    // Sanity: every dependent row exists before delete.
    await expectTableCounts([
      ['SELECT COUNT(*) AS n FROM issue_comments WHERE issue_id = ?', ONE_ROW, issueId],
      [
        'SELECT COUNT(*) AS n FROM issue_links WHERE source_issue_id = ? OR target_issue_id = ?',
        TWO_ROWS,
        issueId,
        issueId,
      ],
      ['SELECT COUNT(*) AS n FROM custom_field_values WHERE issue_id = ?', ONE_ROW, issueId],
      ['SELECT COUNT(*) AS n FROM issue_file_claims WHERE issue_id = ?', ONE_ROW, issueId],
      ['SELECT COUNT(*) AS n FROM issue_leases WHERE issue_id = ?', ONE_ROW, issueId],
      [
        'SELECT COUNT(*) AS n FROM claim_conflicts WHERE rejected_issue_id = ? OR holding_issue_id = ?',
        ONE_ROW,
        issueId,
        issueId,
      ],
      ['SELECT COUNT(*) AS n FROM wip_cap_denials WHERE issue_id = ?', ONE_ROW, issueId],
      ['SELECT COUNT(*) AS n FROM issue_gate_rejections WHERE issue_id = ?', ONE_ROW, issueId],
      ['SELECT COUNT(*) AS n FROM agent_sessions WHERE issue_id = ?', ONE_ROW, issueId],
      ['SELECT COUNT(*) AS n FROM feedback WHERE linked_issue_id = ?', ONE_ROW, issueId],
      ["SELECT COUNT(*) AS n FROM attachments WHERE entity_type = 'issue' AND entity_id = ?", ONE_ROW, issueId],
      ['SELECT COUNT(*) AS n FROM issues WHERE parent_id = ?', ONE_ROW, issueId],
    ])

    // --- act ---
    const deleteRes = await fetchNativeApi(`http://localhost/api/issues/${issueId}`, {
      headers: authHeaders(token, slug),
      method: 'DELETE',
    })
    expect(deleteRes.status).toBe(200)

    // --- assert: nothing references the deleted issue any more ---
    await expect(env.DB.prepare('SELECT id FROM issues WHERE id = ?').bind(issueId).first()).resolves.toBeNull()
    await expect(
      env.DB.prepare('SELECT issue_id FROM issues_fts WHERE issue_id = ?').bind(issueId).first(),
    ).resolves.toBeNull()
    await expectTableCounts([
      ['SELECT COUNT(*) AS n FROM issue_comments WHERE issue_id = ?', NO_ROWS, issueId],
      ['SELECT COUNT(*) AS n FROM share_tokens WHERE issue_id = ?', NO_ROWS, issueId],
      [
        'SELECT COUNT(*) AS n FROM issue_links WHERE source_issue_id = ? OR target_issue_id = ?',
        NO_ROWS,
        issueId,
        issueId,
      ],
      ['SELECT COUNT(*) AS n FROM custom_field_values WHERE issue_id = ?', NO_ROWS, issueId],
      ['SELECT COUNT(*) AS n FROM issue_file_claims WHERE issue_id = ?', NO_ROWS, issueId],
      ['SELECT COUNT(*) AS n FROM issue_leases WHERE issue_id = ?', NO_ROWS, issueId],
      [
        'SELECT COUNT(*) AS n FROM claim_conflicts WHERE rejected_issue_id = ? OR holding_issue_id = ?',
        NO_ROWS,
        issueId,
        issueId,
      ],
      ['SELECT COUNT(*) AS n FROM wip_cap_denials WHERE issue_id = ?', NO_ROWS, issueId],
      ['SELECT COUNT(*) AS n FROM issue_gate_rejections WHERE issue_id = ?', NO_ROWS, issueId],
      ["SELECT COUNT(*) AS n FROM attachments WHERE entity_type = 'issue' AND entity_id = ?", NO_ROWS, issueId],
    ])

    await expectDetachedReferences(agentSessionId, feedbackId, childId)
    // R2 object for the attachment is gone too.
    await expect(env.R2.get(r2Key)).resolves.toBeNull()

    // The unrelated issue and its own row are untouched.
    await expect(
      env.DB.prepare('SELECT id FROM issues WHERE id = ?').bind(otherIssueId).first(),
    ).resolves.not.toBeNull()
  })
})

/*
 * PROJ-922 review: the dependent-row deletes key on the issue id, so deleting an id
 * from ANOTHER workspace must be a 404 that touches nothing — not a silent wipe of that
 * workspace's comments/links/attachments by an admin of this one.
 */
describe("covers PROJ-922: deleteIssue refuses another workspace's issue", () => {
  test("404s and leaves the other workspace's rows intact", async () => {
    const {
      seedComment: seedForeignComment,
      seedIssue: seedForeignIssue,
      seedProjectFixture,
      authHeaders: buildRequesterHeaders,
    } = await import('./helpers.ts')
    const testFixture = await seedProjectFixture({ role: 'owner' })
    const currentTestFixture = await seedProjectFixture({ role: 'owner' })
    const bIssue = await seedForeignIssue(
      currentTestFixture.workspaceId,
      currentTestFixture.projectId,
      currentTestFixture.userId,
      { title: "B's" },
    )
    await seedForeignComment(bIssue.id, currentTestFixture.userId, 'keep me')

    const res = await fetchNativeApi(`http://localhost/api/issues/${bIssue.id}`, {
      headers: buildRequesterHeaders(testFixture.token, testFixture.slug),
      method: 'DELETE',
    })
    expect(res.status).toBe(404)
    const kept = await env.DB.prepare('SELECT COUNT(*) AS n FROM issue_comments WHERE issue_id = ?')
      .bind(bIssue.id)
      .first<{ n: number }>()
    expect(kept?.n).toBe(1)
  })
})
