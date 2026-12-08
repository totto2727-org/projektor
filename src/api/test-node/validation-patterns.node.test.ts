import { describe, expect, test } from '@effect/vitest'

import { IssueListCursorSchema, ListIssuesSchema } from '#contracts/inputs/issues.ts'
import { CreateProjectSchema, UpdateProjectSchema } from '#contracts/inputs/projects.ts'
import { SlugSchema } from '#contracts/inputs/wiki.ts'
import { CreateWorkspaceSchema } from '#contracts/inputs/workspaces.ts'

describe('public ASCII validation contracts', () => {
  test('accepts the same workspace and wiki slugs', () => {
    expect(CreateWorkspaceSchema.safeParse({ name: 'Workspace', slug: 'abc-09' }).success).toBe(true)
    expect(SlugSchema.parse('abc-09')).toBe('abc-09')
  })

  test.each(['Upper', 'with space', '全角', 'wiki/slug', 'a📚b'])(
    'rejects invalid slug %s with the same diagnostic',
    (slug) => {
      const diagnostic = 'Invalid string: must match pattern /^[a-z0-9-]+$/'

      expect(CreateWorkspaceSchema.safeParse({ name: 'Workspace', slug }).error?.issues).toContainEqual(
        expect.objectContaining({ path: ['slug'], message: diagnostic }),
      )
      expect(SlugSchema.safeParse(slug).error?.issues).toContainEqual(expect.objectContaining({ message: diagnostic }))
    },
  )

  test('normalizes an ASCII key and rejects non-ASCII case-folding lookalikes on create and update', () => {
    expect(CreateProjectSchema.parse({ name: 'Project', key: 'aZ9' }).key).toBe('AZ9')
    expect(UpdateProjectSchema.parse({ key: 'm2' }).key).toBe('M2')

    const invalidKeys = ['9Z', 'ſp', 'pſ', 'K9', 'pK']

    expect(
      invalidKeys.map((key) => CreateProjectSchema.safeParse({ name: 'Project', key }).error?.issues[0]?.message),
    ).toStrictEqual(invalidKeys.map(() => 'Invalid string: must match pattern /^[A-Z][A-Z0-9]*$/i'))
    expect(UpdateProjectSchema.safeParse({ key: 'ſp' }).error?.issues[0]?.path).toStrictEqual(['key'])
  })

  test('retains numeric and composite cursors and rejects non-ASCII digits', () => {
    expect(IssueListCursorSchema.parse(123)).toStrictEqual({ createdAt: 123 })
    expect(IssueListCursorSchema.parse('123:a-B9')).toStrictEqual({ createdAt: 123, id: 'a-B9' })
    expect(ListIssuesSchema.safeParse({ cursor: '１２３:a-B9' }).error?.issues[0]?.path).toStrictEqual(['cursor'])
    expect(ListIssuesSchema.safeParse({ cursor: '123/a-B9' }).success).toBe(false)
  })
})
