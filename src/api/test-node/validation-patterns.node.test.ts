import { assert, describe, expect, test } from '@effect/vitest'
import { Result, Schema } from 'effect'

import { ValidationError } from '#contracts/errors.ts'
import { IssueListCursorSchema, ListIssuesSchema } from '#contracts/inputs/issues.ts'
import { CreateProjectSchema, UpdateProjectSchema } from '#contracts/inputs/projects.ts'
import { SlugSchema } from '#contracts/inputs/wiki.ts'
import { CreateWorkspaceSchema } from '#contracts/inputs/workspaces.ts'

const decodeCreateWorkspace = Schema.decodeUnknownResult(CreateWorkspaceSchema)
const decodeCreateProject = Schema.decodeUnknownResult(CreateProjectSchema)
const decodeUpdateProject = Schema.decodeUnknownResult(UpdateProjectSchema)

const fieldErrorsOf = (decoded: Result.Result<unknown, Schema.SchemaError>): Record<string, string[]> | undefined => {
  assert(Result.isFailure(decoded))
  return ValidationError.fromSchemaError(decoded.failure).issues.fieldErrors
}

describe('public ASCII validation contracts', () => {
  test('accepts the same workspace and wiki slugs', () => {
    expect(Result.isSuccess(decodeCreateWorkspace({ name: 'Workspace', slug: 'abc-09' }))).toBe(true)
    expect(SlugSchema.parse('abc-09')).toBe('abc-09')
  })

  test.each(['Upper', 'with space', '全角', 'wiki/slug', 'a📚b'])(
    'rejects invalid slug %s with the same diagnostic',
    (slug) => {
      const diagnostic = 'Invalid string: must match pattern /^[a-z0-9-]+$/'

      expect(fieldErrorsOf(decodeCreateWorkspace({ name: 'Workspace', slug }))?.slug).toContain(diagnostic)
      expect(SlugSchema.safeParse(slug).error?.issues).toContainEqual(expect.objectContaining({ message: diagnostic }))
    },
  )

  test('normalizes an ASCII key and rejects non-ASCII case-folding lookalikes on create and update', () => {
    expect(Result.getOrThrow(decodeCreateProject({ name: 'Project', key: 'aZ9' })).key).toBe('AZ9')
    expect(Result.getOrThrow(decodeUpdateProject({ key: 'm2' })).key).toBe('M2')

    const invalidKeys = ['9Z', 'ſp', 'pſ', 'K9', 'pK']

    expect(
      invalidKeys.map((key) => fieldErrorsOf(decodeCreateProject({ name: 'Project', key }))?.key[0]),
    ).toStrictEqual(invalidKeys.map(() => 'Invalid string: must match pattern /^[A-Z][A-Z0-9]*$/i'))
    expect(fieldErrorsOf(decodeUpdateProject({ key: 'ſp' }))).toHaveProperty('key')
  })

  test('retains numeric and composite cursors and rejects non-ASCII digits', () => {
    expect(IssueListCursorSchema.parse(123)).toStrictEqual({ createdAt: 123 })
    expect(IssueListCursorSchema.parse('123:a-B9')).toStrictEqual({ createdAt: 123, id: 'a-B9' })
    expect(ListIssuesSchema.safeParse({ cursor: '１２３:a-B9' }).error?.issues[0]?.path).toStrictEqual(['cursor'])
    expect(ListIssuesSchema.safeParse({ cursor: '123/a-B9' }).success).toBe(false)
  })
})
