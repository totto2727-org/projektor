import { assert, describe, expect, test } from 'vite-plus/test'

import { capPage, shapeIssue, toPage } from '#api/mcp/serialize.ts'

describe('covers PROJ-891: serializer (unit)', () => {
  test('toPage omits next when there is no further page', () => {
    expect(toPage([1])).toStrictEqual({ items: [1] })
    expect(toPage([1], 5)).toStrictEqual({ items: [1], next: '5' })
  })

  test('capPage keeps valid JSON under the cap, marks truncated, and resumes from the last kept item', () => {
    const items = Array.from({ length: 50 }, (_value, index) => ({ n: index, pad: 'x'.repeat(100) }))
    const out = capPage(toPage(items, 'orig'), { max: 1000, cursorOf: (index) => `c${index}` })
    const text = JSON.stringify(out)
    expect(text.length).toBeLessThanOrEqual(1000)
    expect(JSON.parse(text)).toStrictEqual(out)
    expect(out).toMatchObject({ truncated: true, next: `c${out.items.length - 1}` })
    expect(out.items.length).toBeGreaterThan(0)
    expect(out.items.length).toBeLessThan(50)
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
