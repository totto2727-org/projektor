import { describe, expect, test } from 'vite-plus/test'

import { safeDecodeURIComponent, wikiPagePath } from '#contracts/urls.ts'

// PROJ-512 finding 6: the server-side branch that calls safeDecodeURIComponent
// (worker.ts's SSR fallback) is unreachable in this test env — ASSETS is absent, so
// `if (!c.env.ASSETS) return c.notFound()` fires before it (see health.test.ts).
// Test the pure function directly against a spread of malformed percent-escapes.
describe('safeDecodeURIComponent with valid and malformed escapes', () => {
  test('decodes a well-formed percent-escape', () => {
    expect(safeDecodeURIComponent('100%25')).toBe('100%')
  })

  test("returns null for a bare '%' with no following hex digits", () => {
    expect(safeDecodeURIComponent('100%')).toBeUndefined()
  })

  test("returns null for a truncated escape ('%2' missing its second hex digit)", () => {
    expect(safeDecodeURIComponent('a%2')).toBeUndefined()
  })

  test("returns null for a non-hex escape ('%zz')", () => {
    expect(safeDecodeURIComponent('a%zz')).toBeUndefined()
  })

  test("returns null for a truncated multibyte sequence ('%E0%A4%A')", () => {
    expect(safeDecodeURIComponent('%E0%A4%A')).toBeUndefined()
  })

  test('passes through a string with no percent-escapes unchanged', () => {
    expect(safeDecodeURIComponent('plain-slug')).toBe('plain-slug')
  })
})

describe('wikiPagePath for encoded wiki slugs', () => {
  test('percent-encodes the slug into the path', () => {
    expect(wikiPagePath('my-page')).toBe('/wiki/my-page')
  })
})
