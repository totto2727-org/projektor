import { assert, describe, expect, test } from '@effect/vitest'
import { Schema, Iterable } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runInOrder, runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import {
  authHeaders,
  seedCustomFieldDef,
  seedCustomFieldValue,
  seedFixture,
  seedIssue,
  seedMember,
  seedProject,
  seedProjectFixture,
  seedToken,
  seedUser,
} from './helpers.ts'
import { stringifyOrderedFields, fetchNativeApi } from './native-fetch.ts'
import { IdResponse, JsonListResponse, readNativeJson } from './response-json.ts'

// ─── Definition CRUD ──────────────────────────────────────────────────────────

const customField = Schema.Struct({ key: Schema.String, value: Schema.String })
const issueCustomFields = Schema.Struct({ customFields: Schema.mutable(Schema.Array(customField)) })
const IssueListCustomFieldsSchema = Schema.Struct({ items: Schema.mutable(Schema.Array(issueCustomFields)) })

type TestData = Readonly<{
  slug: string
  token: string
  workspaceId: string
}>

const seedTestData = async function seedTestData(): Promise<TestData> {
  const fixture = await seedFixture({ role: 'owner' })
  const { token } = fixture
  const { slug } = fixture.workspace
  const workspaceId = fixture.workspace.id
  return { slug, token, workspaceId }
}

describe('custom Field Definitions API', () => {
  test('handles GET /api/custom-fields returns empty list initially', async () => {
    const { slug, token } = await seedTestData()
    const res = await fetchNativeApi('http://localhost/api/custom-fields', {
      headers: authHeaders(token, slug),
    })

    expect(res.status).toBe(200)

    const list = await readNativeJson(res, JsonListResponse)

    expect(Array.isArray(list)).toBe(true)
    expect(list).toHaveLength(0)
  })

  test('handles POST /api/custom-fields creates a text field (owner)', async () => {
    const { slug, token } = await seedTestData()
    const res = await fetchNativeApi('http://localhost/api/custom-fields', {
      body: JSON.stringify({ key: 'sprint', label: 'Sprint', type: 'text' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(res.status).toBe(201)

    const body = await readNativeJson(res, Schema.Struct({ id: Schema.String, key: Schema.String }))

    expect(isNonEmptyText(body.id)).toBe(true)
    expect(body.key).toBe('sprint')
  })

  test('handles POST /api/custom-fields creates a number field', async () => {
    const { slug, token } = await seedTestData()
    const res = await fetchNativeApi('http://localhost/api/custom-fields', {
      body: JSON.stringify({ key: 'story_points', label: 'Story Points', type: 'number' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(res.status).toBe(201)
  })

  test('handles POST /api/custom-fields creates a select field with options', async () => {
    const { slug, token } = await seedTestData()
    const res = await fetchNativeApi('http://localhost/api/custom-fields', {
      body: stringifyOrderedFields([
        ['key', 'size'],
        ['label', 'Size'],
        ['type', 'select'],
        ['options', ['S', 'M', 'L']],
      ]),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(res.status).toBe(201)
  })

  test('handles POST /api/custom-fields rejects duplicate key', async () => {
    const { slug, token, workspaceId } = await seedTestData()
    await seedCustomFieldDef(workspaceId, { key: 'sprint', type: 'text' })
    const res = await fetchNativeApi('http://localhost/api/custom-fields', {
      body: JSON.stringify({ key: 'sprint', label: 'Sprint 2', type: 'text' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(res.status).toBe(409)
  })

  test('handles POST /api/custom-fields rejects invalid key format', async () => {
    const { slug, token } = await seedTestData()
    const res = await fetchNativeApi('http://localhost/api/custom-fields', {
      body: JSON.stringify({ key: 'Bad Key!', label: 'Bad', type: 'text' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(res.status).toBe(400)
  })

  test('handles POST /api/custom-fields returns 403 for member role', async () => {
    const { slug, workspaceId } = await seedTestData()
    const memberUser = await seedUser('member@example.com')
    await seedMember(workspaceId, memberUser.id, 'member')
    const memberToken = await seedToken(workspaceId, memberUser.id)

    const res = await fetchNativeApi('http://localhost/api/custom-fields', {
      body: JSON.stringify({ key: 'sprint', label: 'Sprint', type: 'text' }),
      headers: authHeaders(memberToken, slug),
      method: 'POST',
    })

    expect(res.status).toBe(403)
  })
})

describe('custom field updates and deletion', () => {
  test('handles PATCH /api/custom-fields/:id updates label', async () => {
    const { slug, token, workspaceId } = await seedTestData()
    const { id } = await seedCustomFieldDef(workspaceId, {
      key: 'sp',
      label: 'Story Points',
      type: 'number',
    })

    const res = await fetchNativeApi(`http://localhost/api/custom-fields/${id}`, {
      body: JSON.stringify({ label: 'Points' }),
      headers: authHeaders(token, slug),
      method: 'PATCH',
    })

    expect(res.status).toBe(200)

    const listRes = await fetchNativeApi('http://localhost/api/custom-fields', {
      headers: authHeaders(token, slug),
    })
    const list = await readNativeJson(
      listRes,
      Schema.Array(Schema.Struct({ key: Schema.String, label: Schema.String })).pipe(Schema.mutable),
    )

    expect(list.find((field) => field.key === 'sp')?.label).toBe('Points')
  })

  test('handles PATCH /api/custom-fields/:id updates options for select field', async () => {
    const { slug, token, workspaceId } = await seedTestData()
    const { id } = await seedCustomFieldDef(workspaceId, {
      key: 'size',
      options: ['S', 'M'],
      type: 'select',
    })

    const res = await fetchNativeApi(`http://localhost/api/custom-fields/${id}`, {
      body: JSON.stringify({ options: ['S', 'M', 'L', 'XL'] }),
      headers: authHeaders(token, slug),
      method: 'PATCH',
    })

    expect(res.status).toBe(200)
  })

  test('handles PATCH /api/custom-fields/:id returns 404 for unknown id', async () => {
    const { slug, token } = await seedTestData()
    const res = await fetchNativeApi(`http://localhost/api/custom-fields/${await runTestEffect(fixtureUuid)}`, {
      body: JSON.stringify({ label: 'Ghost' }),
      headers: authHeaders(token, slug),
      method: 'PATCH',
    })

    expect(res.status).toBe(404)
  })
})

describe('custom field updates and deletion (continued)', () => {
  test('handles DELETE /api/custom-fields/:id removes a field', async () => {
    const { slug, token, workspaceId } = await seedTestData()
    const { id } = await seedCustomFieldDef(workspaceId, { key: 'sprint', type: 'text' })

    const res = await fetchNativeApi(`http://localhost/api/custom-fields/${id}`, {
      headers: authHeaders(token, slug),
      method: 'DELETE',
    })

    expect(res.status).toBe(200)

    const listRes = await fetchNativeApi('http://localhost/api/custom-fields', {
      headers: authHeaders(token, slug),
    })
    const list = await readNativeJson(listRes, JsonListResponse)

    expect(list).toHaveLength(0)
  })

  test('handles DELETE /api/custom-fields/:id returns 409 when in use', async () => {
    const { slug, token, workspaceId } = await seedTestData()
    const { id: fieldId } = await seedCustomFieldDef(workspaceId, { key: 'sprint', type: 'text' })
    const project = await seedProject(workspaceId)
    const user = await seedUser('u2@example.com')
    await seedMember(workspaceId, user.id, 'member')
    const issue = await seedIssue(workspaceId, project.id, user.id)
    await seedCustomFieldValue(issue.id, fieldId, 'sprint-1')

    const res = await fetchNativeApi(`http://localhost/api/custom-fields/${fieldId}`, {
      headers: authHeaders(token, slug),
      method: 'DELETE',
    })

    expect(res.status).toBe(409)
  })

  test('custom fields are workspace-scoped', async () => {
    const { workspaceId } = await seedTestData()
    await seedCustomFieldDef(workspaceId, { key: 'sp', type: 'number' })
    const other = await seedFixture({ role: 'owner' })

    const res = await fetchNativeApi('http://localhost/api/custom-fields', {
      headers: authHeaders(other.token, other.workspace.slug),
    })
    const list = await readNativeJson(res, JsonListResponse)

    expect(list).toHaveLength(0)
  })
})

// ─── Value validation ─────────────────────────────────────────────────────────

describe('custom Field Values — validation', () => {
  test('rejects unknown custom field key on create', async () => {
    const { projectId, slug, token } = await seedProjectFixture({ role: 'owner' })
    const res = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ customFields: { unknown_field: 'value' }, projectId, title: 'Test' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(res.status).toBe(400)
  })

  test('rejects unknown custom field key on update', async () => {
    const { projectId, slug, token, userId, workspaceId } = await seedProjectFixture({ role: 'owner' })
    const issue = await seedIssue(workspaceId, projectId, userId)
    const res = await fetchNativeApi(`http://localhost/api/issues/${issue.id}`, {
      body: JSON.stringify({ customFields: { ghost_field: '5' } }),
      headers: authHeaders(token, slug),
      method: 'PATCH',
    })

    expect(res.status).toBe(400)
  })

  test('rejects non-numeric value for number field', async () => {
    const { projectId, slug, token, workspaceId } = await seedProjectFixture({ role: 'owner' })
    await seedCustomFieldDef(workspaceId, { key: 'sp', label: 'SP', type: 'number' })
    const res = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ customFields: { sp: 'not-a-number' }, projectId, title: 'Test' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(res.status).toBe(400)
  })

  test('rejects invalid option for select field', async () => {
    const { projectId, slug, token, workspaceId } = await seedProjectFixture({ role: 'owner' })
    await seedCustomFieldDef(workspaceId, {
      key: 'size',
      label: 'Size',
      options: ['S', 'M', 'L'],
      type: 'select',
    })
    const res = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ customFields: { size: 'XL' }, projectId, title: 'Test' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(res.status).toBe(400)
  })

  test('accepts valid option for select field', async () => {
    const { projectId, slug, token, workspaceId } = await seedProjectFixture({ role: 'owner' })
    await seedCustomFieldDef(workspaceId, {
      key: 'size',
      label: 'Size',
      options: ['S', 'M', 'L'],
      type: 'select',
    })
    const res = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ customFields: { size: 'M' }, projectId, title: 'Test' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(res.status).toBe(201)
  })

  test('accepts valid number for number field', async () => {
    const { projectId, slug, token, workspaceId } = await seedProjectFixture({ role: 'owner' })
    await seedCustomFieldDef(workspaceId, { key: 'sp', label: 'SP', type: 'number' })
    const res = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ customFields: { sp: '5' }, projectId, title: 'Test' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(res.status).toBe(201)
  })

  test('rejects invalid date for date field', async () => {
    const { projectId, slug, token, workspaceId } = await seedProjectFixture({ role: 'owner' })
    await seedCustomFieldDef(workspaceId, { key: 'due', label: 'Due', type: 'date' })
    const res = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ customFields: { due: 'not-a-date' }, projectId, title: 'Test' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(res.status).toBe(400)
  })
})

// ─── Resolved-on-read & batch-load ───────────────────────────────────────────

describe('custom Fields — resolved on read', () => {
  test('handles GET /api/issues/:id returns customFields array', async () => {
    const { projectId, slug, token, workspaceId } = await seedProjectFixture({ role: 'owner' })
    await seedCustomFieldDef(workspaceId, {
      key: 'sp',
      label: 'Story Points',
      type: 'number',
    })
    const res = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ customFields: { sp: '8' }, projectId, title: 'With SP' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id: issueId } = await readNativeJson(res, IdResponse)

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${issueId}`, {
      headers: authHeaders(token, slug),
    })
    const issueShape = Schema.Struct({
      customFields: Schema.Array(Schema.Struct({ key: Schema.String, value: Schema.String })).pipe(Schema.mutable),
    })
    const issue = await readNativeJson(getRes, issueShape)

    expect(Array.isArray(issue.customFields)).toBe(true)

    const sp = issue.customFields.find((field) => field.key === 'sp')

    expect(sp?.value).toBe('8')
  })

  test('handles GET /api/issues list returns customFields per issue (batch-loaded, no N+1)', async () => {
    expect.hasAssertions()

    const { projectId, slug, token, userId, workspaceId } = await seedProjectFixture({ role: 'owner' })
    const { id: fieldId } = await seedCustomFieldDef(workspaceId, {
      key: 'sp',
      label: 'SP',
      type: 'number',
    })

    await runInOrder([1, 2, 3], async (index): Promise<void> => {
      const issue = await seedIssue(workspaceId, projectId, userId, { title: `Issue ${index}` })
      await seedCustomFieldValue(issue.id, fieldId, String(index * 3))
    })

    const res = await fetchNativeApi('http://localhost/api/issues', {
      headers: authHeaders(token, slug),
    })
    const page = await readNativeJson(res, IssueListCustomFieldsSchema)

    expect(page.items).toHaveLength(3)

    Iterable.forEach(page.items, (item) => {
      expect(Array.isArray(item.customFields)).toBe(true)

      const sp = item.customFields.find((field) => field.key === 'sp')

      expect(sp).toBeDefined()
    })
  })
})

describe('custom Fields — resolved on read (continued)', () => {
  test('handles PATCH /api/issues/:id updates a custom field value', async () => {
    const { projectId, slug, token, workspaceId } = await seedProjectFixture({ role: 'owner' })
    await seedCustomFieldDef(workspaceId, { key: 'sp', label: 'SP', type: 'number' })
    const createRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ customFields: { sp: '3' }, projectId, title: 'SP issue' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id: issueId } = await readNativeJson(createRes, IdResponse)

    await fetchNativeApi(`http://localhost/api/issues/${issueId}`, {
      body: JSON.stringify({ customFields: { sp: '13' } }),
      headers: authHeaders(token, slug),
      method: 'PATCH',
    })

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${issueId}`, {
      headers: authHeaders(token, slug),
    })
    const issueShape = Schema.Struct({
      customFields: Schema.Array(Schema.Struct({ key: Schema.String, value: Schema.String })).pipe(Schema.mutable),
    })
    const issue = await readNativeJson(getRes, issueShape)

    expect(issue.customFields.find((field) => field.key === 'sp')?.value).toBe('13')
  })

  test('issue with no custom field values returns empty customFields array', async () => {
    const { projectId, slug, token, userId, workspaceId } = await seedProjectFixture({ role: 'owner' })
    await seedCustomFieldDef(workspaceId, { key: 'sp', label: 'SP', type: 'number' })
    const issue = await seedIssue(workspaceId, projectId, userId)

    const res = await fetchNativeApi(`http://localhost/api/issues/${issue.id}`, {
      headers: authHeaders(token, slug),
    })
    const body = await readNativeJson(
      res,
      Schema.Struct({ customFields: Schema.Array(Schema.Unknown).pipe(Schema.mutable) }),
    )

    expect(Array.isArray(body.customFields)).toBe(true)
    expect(body.customFields).toHaveLength(0)
  })
})

// ─── Filter by custom field ───────────────────────────────────────────────────

describe('custom Fields — list_issues filter', () => {
  test('handles GET /api/issues?cfKey=sp&cfOp=eq&cfValue=5 returns matching issues', async () => {
    const { projectId, slug, token, userId, workspaceId } = await seedProjectFixture({ role: 'owner' })
    const { id: fieldId } = await seedCustomFieldDef(workspaceId, {
      key: 'sp',
      label: 'SP',
      type: 'number',
    })

    const i1 = await seedIssue(workspaceId, projectId, userId, { title: 'SP5' })
    const i2 = await seedIssue(workspaceId, projectId, userId, { title: 'SP8' })
    await seedCustomFieldValue(i1.id, fieldId, '5')
    await seedCustomFieldValue(i2.id, fieldId, '8')

    const res = await fetchNativeApi('http://localhost/api/issues?cfKey=sp&cfOp=eq&cfValue=5', {
      headers: authHeaders(token, slug),
    })
    const pageShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ title: Schema.String })).pipe(Schema.mutable),
    })
    const page = await readNativeJson(res, pageShape)

    expect(page.items).toHaveLength(1)
    expect(page.items[0].title).toBe('SP5')
  })

  test('handles GET /api/issues?cfKey=sp&cfOp=gt&cfValue=5 returns numeric comparison', async () => {
    const { projectId, slug, token, userId, workspaceId } = await seedProjectFixture({ role: 'owner' })
    const { id: fieldId } = await seedCustomFieldDef(workspaceId, {
      key: 'sp',
      label: 'SP',
      type: 'number',
    })

    const i1 = await seedIssue(workspaceId, projectId, userId, { title: 'SP3' })
    const i2 = await seedIssue(workspaceId, projectId, userId, { title: 'SP8' })
    const i3 = await seedIssue(workspaceId, projectId, userId, { title: 'SP13' })
    await seedCustomFieldValue(i1.id, fieldId, '3')
    await seedCustomFieldValue(i2.id, fieldId, '8')
    await seedCustomFieldValue(i3.id, fieldId, '13')

    const res = await fetchNativeApi('http://localhost/api/issues?cfKey=sp&cfOp=gt&cfValue=5', {
      headers: authHeaders(token, slug),
    })
    const pageShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ title: Schema.String })).pipe(Schema.mutable),
    })
    const page = await readNativeJson(res, pageShape)

    expect(page.items).toHaveLength(2)

    const titles = page.items.map((item) => item.title).toSorted()

    expect(titles).toStrictEqual(['SP13', 'SP8'])
  })

  test('handles GET /api/issues with unknown cfKey returns 400', async () => {
    const { slug, token } = await seedProjectFixture({ role: 'owner' })
    const res = await fetchNativeApi('http://localhost/api/issues?cfKey=nonexistent&cfOp=eq&cfValue=x', {
      headers: authHeaders(token, slug),
    })

    expect(res.status).toBe(400)
  })
})

// ─── Story points seed ────────────────────────────────────────────────────────

describe('custom Fields — story_points seed', () => {
  test('seedDefaultCustomFields creates story_points for new workspace', async () => {
    const { seedDefaultCustomFields } = await import('#commands/custom-fields.ts')
    const ws = await runTestEffect(fixtureUuid)
    const now = currentEpochSeconds()
    await env.DB.prepare('INSERT INTO workspaces (id, name, slug, created_at) VALUES (?, ?, ?, ?)')
      .bind(ws, 'Test WS', `seed-test-${ws.slice(0, 8)}`, now)
      .run()

    await runTestEffect(seedDefaultCustomFields(env.DB, ws))

    const row = await env.DB.prepare(
      `SELECT key, label, type FROM custom_field_definitions WHERE workspace_id = ? AND key = 'story_points'`,
    )
      .bind(ws)
      .first<{ key: string; label: string; type: string }>()
    assert.isNotNull(row)

    expect(row.key).toBe('story_points')
    expect(row.label).toBe('Story Points')
    expect(row.type).toBe('number')
  })

  test('seedDefaultCustomFields is idempotent', async () => {
    const { seedDefaultCustomFields } = await import('#commands/custom-fields.ts')
    const ws = await runTestEffect(fixtureUuid)
    const now = currentEpochSeconds()
    await env.DB.prepare('INSERT INTO workspaces (id, name, slug, created_at) VALUES (?, ?, ?, ?)')
      .bind(ws, 'Test WS 2', `seed-idempotent-${ws.slice(0, 8)}`, now)
      .run()

    await runTestEffect(seedDefaultCustomFields(env.DB, ws))
    await runTestEffect(seedDefaultCustomFields(env.DB, ws))

    const { results } = await env.DB.prepare(
      `SELECT id FROM custom_field_definitions WHERE workspace_id = ? AND key = 'story_points'`,
    )
      .bind(ws)
      .all()

    expect(results).toHaveLength(1)
  })
})
