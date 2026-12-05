import { Iterable, Result } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { ApiError } from '#contracts/errors.ts'
import { schema } from '#db'
import { createTestDatabase } from '@/test/database.ts'

import {
  authorizeDataEntity,
  dataError,
  makeDataContext,
  requireDataProject,
  requireDataWorkspace,
  visibleProjectPredicate,
} from './data-context.ts'
import type { RequestScope } from './scope.ts'

const workspace = { id: 'wa', slug: 'alpha', name: 'Alpha', role: 'member' } as const
const project = {
  id: 'pa',
  key: 'ALPHA',
  slug: 'alpha-project',
  name: 'Alpha',
  // oxlint-disable-next-line unicorn/no-null -- The project row has no stored description.
  description: null,
  workspace_id: 'wa',
  workspace_slug: 'alpha',
  workspace_name: 'Alpha',
  open_issue_count: 0,
  backlog_issue_count: 0,
  // oxlint-disable-next-line unicorn/no-null -- SQL NULL denotes an active project.
  archived_at: null,
  created_at: 1,
  updated_at: 1,
}
const scope: RequestScope = {
  user: { id: 'u', email: 'user@example.test', name: 'User' },
  workspaces: [workspace],
  projects: [project],
  selection: { kind: 'global' },
}

describe('frontend application data authorization', () => {
  test('requires explicit or selected authenticated workspace, never a first membership', () => {
    expect(() => requireDataWorkspace(scope)).toThrow('Selected workspace is not accessible.')
    expect(requireDataWorkspace(scope, 'wa')).toBe(workspace)
    expect(requireDataWorkspace({ ...scope, selection: { kind: 'workspace', workspace } })).toBe(workspace)
    expect(() => requireDataWorkspace(scope, 'other')).toThrow('Selected workspace is not accessible.')
  })

  test('hides inaccessible project existence and enforces matching workspace catalog membership', () => {
    expect.hasAssertions()
    expect(requireDataProject(scope, 'pa', 'wa')).toBe(project)
    Iterable.forEach(
      [
        [scope, 'hidden', 'wa'],
        [scope, 'pa', 'other'],
        [{ ...scope, workspaces: [] }, 'pa', 'wa'],
        [{ ...scope, workspaces: [{ ...workspace, slug: 'renamed' }] }, 'pa', 'wa'],
      ] as const,
      ([current, id, workspaceId]) => {
        const result = Result.try(() => requireDataProject(current, id, workspaceId))
        assert(Result.isFailure(result), 'Expected project access to be denied')
        const denial = result.failure
        expect(denial).toHaveProperty('_tag', 'ScopeError')
        expect(denial).toMatchObject({ status: 404 })
      },
    )
  })

  test('authorizes workspace wiki rows with null project and project entities against the visible catalog', () => {
    // oxlint-disable-next-line unicorn/no-null -- A workspace wiki has a SQL NULL project foreign key.
    const wiki = { projectId: null, title: 'Workspace page' }
    expect(authorizeDataEntity(scope, 'wa', wiki)).toBe(wiki)
    expect(authorizeDataEntity(scope, 'wa', { projectId: 'pa' })).toStrictEqual({ projectId: 'pa' })
    expect(() => authorizeDataEntity(scope, 'wa', { projectId: 'hidden' })).toThrow(
      'Selected project is not accessible.',
    )
    expect(() => authorizeDataEntity(scope, 'wa', undefined)).toThrow('Not found.')
    expect(() => authorizeDataEntity({ ...scope, workspaces: [] }, 'wa', wiki)).toThrow(
      'Selected workspace is not accessible.',
    )
  })

  test('keeps role/grant predicate policy in the web app with owner/admin bypass only', () => {
    expect.hasAssertions()
    expect(visibleProjectPredicate(scope, 'wa', schema.issues.projectId)).toBeDefined()
    Iterable.forEach(['owner', 'admin'] as const, (role) => {
      expect(
        visibleProjectPredicate({ ...scope, workspaces: [{ ...workspace, role }] }, 'wa', schema.issues.projectId),
      ).toBeUndefined()
    })
    expect(() => visibleProjectPredicate(scope, 'other', schema.issues.projectId)).toThrow(
      'Selected workspace is not accessible.',
    )
  })

  test('binds data context to request services and rejects missing bindings', () => {
    const database = createTestDatabase()
    const { db } = database
    try {
      expect(makeDataContext({ db }, scope, 'wa')).toMatchObject({
        db,
        scope,
        userId: 'u',
        workspace,
        workspaceId: 'wa',
      })
    } finally {
      database.close()
    }
    // @ts-expect-error Simulate a runtime deployment missing the required D1 binding.
    expect(() => makeDataContext({ db: undefined }, scope, 'wa')).toThrow('The application database is not configured.')
  })

  test('does not accept anonymous public membership as authenticated workspace authorization', () => {
    const publicScope = {
      ...scope,
      user: { ...scope.user, email: 'public-viewer@projektor.local' },
    }
    expect(() => requireDataWorkspace(publicScope, 'wa')).toThrow('An interactive browser session is required.')
  })

  test('redacts driver causes and preserves existing typed API errors', () => {
    // oxlint-disable-next-line rules/require-tagged-error -- Exercise redaction of an ordinary untagged driver error.
    const error = dataError(new Error('SQL private credentials'))
    expect(error).toHaveProperty('_tag', 'ApiError')
    expect(error).toMatchObject({ message: 'Unable to load project data.', status: 500 })
    expect(JSON.stringify(error)).not.toContain('SQL private credentials')
    const existing = new ApiError({ kind: 'configuration', status: 500, message: 'Unavailable' })
    expect(dataError(existing)).toBe(existing)
  })
})
