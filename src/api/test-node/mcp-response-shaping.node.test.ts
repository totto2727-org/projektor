import { describe, expect, expectTypeOf, test, assert } from '@effect/vitest'
import { Iterable } from 'effect'

import { shapeIssue, splitShapeOpts, capPage, toPage } from '#api/mcp/serialize.ts'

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
  type_id: 't',
  type_key: 'bug',
  type_name: 'Bug',
  status_id: 's',
  status_key: 'todo',
  status_name: 'Todo',
  status_category: 'todo',
  created_by_id: 'u',
  needs_audit: false,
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
  test('full view drops missing values, empty arrays, false defaults and internal ids; parses labels; adds ref/type', () => {
    expect.hasAssertions()

    const out = shapeIssue(raw)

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

  test('summary falls back to an id and omits absent columns while preserving zero and an empty preview', () => {
    const issue = { id: 'i1', assignee_id: 'u', updated_at: 0, body: '', bodyTruncated: false }

    expect(shapeIssue(issue, { view: 'summary' })).toStrictEqual({ id: 'i1', assignee: 'u', updated: 0, body: '' })
  })

  test('verbose and explicit fields omit absence without discarding false or empty values', () => {
    const issue = { ...raw, assignee_id: undefined, body: '', completed_at: 0 }
    const verbose = shapeIssue(issue, { verbose: true })

    expect(verbose).toMatchObject({ needs_audit: false, body: '', completed_at: 0, links: [] })
    expect(verbose).not.toHaveProperty('assignee_id')
    expect(
      shapeIssue(issue, { fields: ['ref', 'assignee_id', 'updated', 'needs_audit', 'body', 'completed_at', 'links'] }),
    ).toStrictEqual({
      needs_audit: false,
      body: '',
      completed_at: 0,
      links: [],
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

  test('uses canonical sources for derived fields and selects only enumerable raw fields', () => {
    const issue = { ...raw, ref: 'spoofed', type: 'spoofed', updated: 'spoofed', url: 'hidden' }
    Object.defineProperty(issue, 'url', { enumerable: false })
    const fields = ['ref', 'type', 'updated', 'url'] as const

    expect(shapeIssue(issue, { fields: [...fields] })).toStrictEqual({ ref: 'PROJ-7', type: 'bug', updated: 2 })

    const noSources = { ref: 'spoofed', type: 'spoofed', updated: 'spoofed', title: 'T' }

    expect(shapeIssue(noSources, { fields: [...fields, 'title'] })).toStrictEqual({ title: 'T' })
  })

  test('full view keeps a custom status_key that differs from the legacy status', () => {
    const base = { title: 'T', status: 'in_progress', project_key: 'P', number: 1 }

    expect(shapeIssue({ ...base, status_key: 'qa' })).toHaveProperty('status_key', 'qa')
    expect(shapeIssue({ ...base, status_key: 'in_progress' })).not.toHaveProperty('status_key')
  })
})

describe('covers PROJ-891: pagination (unit)', () => {
  test('toPage omits next when there is no further page', () => {
    expect(toPage([1])).toStrictEqual({ items: [1] })
    expect(toPage([1], 5)).toStrictEqual({ items: [1], next: '5' })
    expect(toPage([1], 0, { total: 0, flagged: false })).toStrictEqual({
      items: [1],
      next: '0',
      total: 0,
      flagged: false,
    })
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

  test('capPage preserves present falsy metadata and omits an unavailable next cursor', () => {
    const item = 'x'.repeat(100)
    const page = { items: [item, item], next: 'stale', hint: false, total: 0 }

    expect(capPage(page, { max: 170, cursorOf: () => '' })).toStrictEqual({
      items: [item],
      truncated: true,
      hint: false,
      total: 0,
    })
  })
})
