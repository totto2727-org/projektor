import { Iterable, Schema } from 'effect'
import { describe, expect, expectTypeOf, test, assert } from 'vite-plus/test'

import { shapeIssue, splitShapeOpts, capPage, toPage } from '#api/mcp/serialize.ts'

import { authHeaders, seedIssue, seedProjectFixture } from './helpers.ts'
import { callIssueFixtureMcpTool } from './issues/scenario-fixture.ts'
import { fetchNativeApi } from './native-fetch.ts'
import {
  JsonRecordResponse,
  ItemsResponse,
  parseNativeMcpText,
  readNativeJson,
  readNativeMcpResultText,
} from './response-json.ts'

/*
 * PROJ-891: MCP response shaping — summary/full views, fields=, no nulls or internal ids,
 * one `{items, next}` pagination shape, and a hard per-result size cap.
 */

const raw = {
  id: 'i1',
  workspace_id: 'w',
  project_id: 'p',
  number: 7,
  title: 'T',
  status: 'todo',
  priority: 'high',
  labels: '["a","b"]',
  // oxlint-disable-next-line unicorn/no-null -- The raw issue row carries SQL NULL for parent_id so the serializer can distinguish omitted fields from requested ones.
  parent_id: null,
  // oxlint-disable-next-line unicorn/no-null -- The raw issue row carries SQL NULL for assignee_id so the serializer can distinguish omitted fields from requested ones.
  assignee_id: null,
  // oxlint-disable-next-line unicorn/no-null -- The raw issue row carries SQL NULL for assignee_name so the serializer can distinguish omitted fields from requested ones.
  assignee_name: null,
  type_id: 't',
  type_key: 'bug',
  type_name: 'Bug',
  status_id: 's',
  status_key: 'todo',
  status_name: 'Todo',
  status_category: 'todo',
  created_by_id: 'u',
  // oxlint-disable-next-line unicorn/no-null -- The raw issue row carries SQL NULL for author_kind so the serializer can distinguish omitted fields from requested ones.
  author_kind: null,
  needs_audit: false,
  // oxlint-disable-next-line unicorn/no-null -- The raw issue row carries SQL NULL for completed_at so the serializer can distinguish omitted fields from requested ones.
  completed_at: null,
  // oxlint-disable-next-line unicorn/no-null -- The raw issue row carries SQL NULL for sprint_id so the serializer can distinguish omitted fields from requested ones.
  sprint_id: null,
  created_at: 1,
  updated_at: 2,
  project_key: 'PROJ',
  project_name: 'Projektor',
  links: [],
  customFields: [],
}
const omittedIssueFields = [
  'workspace_id',
  'project_id',
  'type_id',
  'status_id',
  'created_by_id',
  'project_key',
  'project_name',
  'type_key',
  'type_name',
  'status_key',
  'status_name',
  'parent_id',
  'assignee_id',
  'needs_audit',
  'links',
  'customFields',
  'sprint_id',
  'completed_at',
]

describe('covers PROJ-891: serializer (unit)', () => {
  test('full view drops nulls, empty arrays, false defaults and internal ids; parses labels; adds ref/type', () => {
    expect.hasAssertions()
    const out = shapeIssue(raw, {})
    expect(out.ref).toBe('PROJ-7')
    expect(out.type).toBe('bug')
    expect(out.labels).toStrictEqual(['a', 'b'])
    Iterable.forEach(omittedIssueFields, (field) => {
      expect(out).not.toHaveProperty(field)
    })
    expect(out.status).toBe('todo')
    expect(out.priority).toBe('high')
  })

  test('summary view is {ref,title,status,priority,type,parent?,assignee?,updated}', () => {
    expect(shapeIssue(raw, { view: 'summary' })).toStrictEqual({
      priority: 'high',
      ref: 'PROJ-7',
      status: 'todo',
      title: 'T',
      type: 'bug',
      updated: 2,
    })
    expect(shapeIssue({ ...raw, parent_id: 'P', assignee_name: 'Ann' }, { view: 'summary' })).toMatchObject({
      assignee: 'Ann',
      parent: 'P',
    })
  })

  test('verbose returns the raw row; fields picks (incl. derived ref) with null for absent values', () => {
    expect(shapeIssue(raw, { verbose: true })).toBe(raw)
    expect(shapeIssue(raw, { fields: ['ref', 'assignee_id', 'updated'] })).toStrictEqual({
      // oxlint-disable-next-line unicorn/no-null -- The raw issue row carries SQL NULL for assignee_id so the serializer can distinguish omitted fields from requested ones.
      assignee_id: null,
      ref: 'PROJ-7',
      updated: 2,
    })
  })

  test('fields accepts a comma-separated string and rejects unknown names', () => {
    expect(splitShapeOpts({ fields: 'ref, title' }).fields).toStrictEqual(['ref', 'title'])
    const invalidOption: unknown = expect.stringContaining('Invalid option')
    const invalidFields: unknown = expect.objectContaining({
      issues: { fieldErrors: { fields: [invalidOption] }, formErrors: [] },
      message: 'Validation failed',
    })
    const invalidView: unknown = expect.objectContaining({
      issues: { fieldErrors: { view: [invalidOption] }, formErrors: [] },
      message: 'Validation failed',
    })
    expect(() => splitShapeOpts({ fields: 'ref,nope' })).toThrow(invalidFields)
    expect(() => splitShapeOpts({ view: 'tiny' })).toThrow(invalidView)
  })

  test('toPage omits next when there is no further page', () => {
    expect(toPage([1])).toStrictEqual({ items: [1] })
    expect(toPage([1], 5)).toStrictEqual({ items: [1], next: '5' })
  })

  test('capPage keeps valid JSON under the cap, marks truncated, and resumes from the last kept item', () => {
    const items = Array.from({ length: 50 }, (_value, index) => ({ n: index, pad: 'x'.repeat(100) }))
    const out = capPage(
      { ...toPage(items, 'orig'), total: items.length },
      {
        max: 1000,
        cursorOf: (index) => `c${index}`,
      },
    )
    const text = JSON.stringify(out)
    expect(text.length).toBeLessThanOrEqual(1000)
    expect(JSON.parse(text)).toStrictEqual(out)
    expect(out).toMatchObject({ truncated: true, next: `c${out.items.length - 1}`, total: items.length })
    expect(out.items.length).toBeGreaterThan(0)
    expect(out.items.length).toBeLessThan(50)
    expectTypeOf(out.total).toEqualTypeOf<number>()
  })

  test('capPage without a cursor drops any stale next and hints at limit; small pages pass through', () => {
    const items = Array.from({ length: 50 }, () => ({ pad: 'x'.repeat(100) }))
    const out = capPage(toPage(items, 'would-skip-items'), { max: 1000 })
    expect(out.truncated).toBe(true)
    expect(out.next).toBeUndefined()
    expect(out.hint).toContain('limit')

    const small = toPage([{ a: 1 }])
    expect(capPage(small)).toBe(small)
  })
})
describe('covers PROJ-891 review fixes (unit)', () => {
  test('capPage backs off to a cut the tool allows (no splitting a shared timestamp)', () => {
    const ts = [1, 1, 2, 2, 2, 3, 3, 4]
    const items = ts.map((timestamp) => ({ t: timestamp, pad: 'x'.repeat(100) }))
    const out = capPage(toPage(items, 'orig'), {
      max: 600,
      cursorOf: (index) => globalThis.String(items[index].t),
      canCutAt: (kept) => items[kept - 1].t !== items[kept]?.t,
    })
    expect(out.truncated).toBe(true)
    const lastItem = out.items.at(-1)
    assert.isDefined(lastItem)
    const last = lastItem.t
    // Nothing sharing the cursor's second was left behind
    expect(items.slice(out.items.length).every((item) => item.t > last)).toBe(true)
    expect(out.next).toBe(globalThis.String(last))
  })

  test('capPage returns the whole page rather than skip items when no safe cut exists', () => {
    const items = Array.from({ length: 30 }, () => ({ t: 5, pad: 'x'.repeat(100) }))
    const page = toPage(items, 'orig')
    const out = capPage(page, {
      max: 1000,
      cursorOf: () => '5',
      canCutAt: (kept) => items[kept - 1].t !== items[kept]?.t,
    })
    expect(out).toBe(page)
  })

  test('capPage leaves an empty page alone', () => {
    const empty = toPage([])
    expect(capPage(empty)).toBe(empty)
  })

  test('full view keeps a custom status_key that differs from the legacy status', () => {
    const base = { title: 'T', status: 'in_progress', project_key: 'P', number: 1 }
    expect(shapeIssue({ ...base, status_key: 'qa' }, {}).status_key).toBe('qa')
    expect(shapeIssue({ ...base, status_key: 'in_progress' }, {})).not.toHaveProperty('status_key')
  })
})
describe('covers PROJ-931 — compact MCP responses', () => {
  test('covers MCP tool result text is minified (no pretty-printing whitespace)', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, userId, workspaceId } = issueMcpFixture
    await seedIssue(workspaceId, projectId, userId, { title: 'Minified check' })
    const res = await callIssueFixtureMcpTool(issueMcpFixture, { arguments: {}, name: 'list_issues' })
    expect(res.error).toBeUndefined()
    const text = readNativeMcpResultText(res.result)
    expect(text).not.toContain('\n')
    expect(text).not.toContain('  ')
    expect(parseNativeMcpText(text, ItemsResponse).items).toBeInstanceOf(globalThis.Array)
  })

  test('covers REST get_issue is still pretty-shaped (unaffected) and keeps null/empty fields', async () => {
    const { projectId, slug, token, userId, workspaceId } = await seedProjectFixture({
      role: 'owner',
    })
    const { id } = await seedIssue(workspaceId, projectId, userId, { title: 'REST unaffected' })
    const res = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(token, slug),
    })
    const issue = await readNativeJson(res, Schema.Record(Schema.String, Schema.Unknown))
    // REST keeps the full shape: empty/null fields are still present.
    expect(issue.links).toStrictEqual([])
    expect(issue.customFields).toStrictEqual([])
    expect(issue.sprint_id).toBeNull()
    expect(issue.assignee_id).toBeNull()
    expect(issue.parent_id).toBeNull()
  })

  test('get_issue omits empty links/rollup/customFields and null sprint/assignee/parent/labels by default', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, userId, workspaceId } = issueMcpFixture
    const { id } = await seedIssue(workspaceId, projectId, userId, { title: 'Compact me' })
    const res = await callIssueFixtureMcpTool(issueMcpFixture, { arguments: { id }, name: 'get_issue' })
    expect(res.error).toBeUndefined()
    const issue = parseNativeMcpText(readNativeMcpResultText(res.result), JsonRecordResponse)
    expect(
      ['links', 'rollup', 'customFields', 'sprint_id', 'assignee_id', 'parent_id', 'labels'].filter(
        (field) => field in issue,
      ),
    ).toStrictEqual([])
    // Non-empty/non-default fields survive untouched.
    expect(issue.title).toBe('Compact me')
  })

  test('get_issue with verbose:true restores the full shape', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, userId, workspaceId } = issueMcpFixture
    const { id } = await seedIssue(workspaceId, projectId, userId, { title: 'Verbose me' })
    const res = await callIssueFixtureMcpTool(issueMcpFixture, { arguments: { id, verbose: true }, name: 'get_issue' })
    expect(res.error).toBeUndefined()
    const issue = parseNativeMcpText(readNativeMcpResultText(res.result), JsonRecordResponse)
    expect(issue).toMatchObject({
      links: [],
      customFields: [],
      // oxlint-disable-next-line unicorn/no-null -- Verbose MCP output retains the sprint_id key for an issue without that relationship.
      sprint_id: null,
      // oxlint-disable-next-line unicorn/no-null -- Verbose MCP output retains the assignee_id key for an issue without that relationship.
      assignee_id: null,
      // oxlint-disable-next-line unicorn/no-null -- Verbose MCP output retains the parent_id key for an issue without that relationship.
      parent_id: null,
    })
    expect(issue).toHaveProperty('rollup')
  })
})
