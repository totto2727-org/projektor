import { describe, expect, test } from '@effect/vitest'
import { Iterable } from 'effect'

import { visibleProjectSqlFragment } from '#commands/access.ts'

import { createFixtureServiceContext } from './helpers.ts'

/*
 * PROJ-317: visibleProjectSqlFragment inlines its column expression verbatim into
 * raw SQL, so it must reject anything that isn't a bare/qualified column identifier
 * before it can become an injection vector.
 */

const memberCtx = createFixtureServiceContext({ role: 'member', userId: 'u1', workspaceId: 'w1' })
const ownerCtx = createFixtureServiceContext({ role: 'owner', userId: 'u1', workspaceId: 'w1' })

describe('visibleProjectSqlFragment column-expression guard', () => {
  test.each(['project_id', 'i.project_id'])('filters %s by the project grants for the member', (column) => {
    const frag = visibleProjectSqlFragment(memberCtx, column)

    expect(frag?.params).toStrictEqual(['u1'])
    expect(frag?.sql).toContain(`ugm.user_id = ? AND gpg.project_id = ${column})`)
  })

  test('omits the owner filter and still validates the expression', () => {
    expect(visibleProjectSqlFragment(ownerCtx, 'i.project_id')).toBeUndefined()
    expect(() => visibleProjectSqlFragment(ownerCtx, 'i.project_id; DROP TABLE issues')).toThrow(
      'projectColExpr must be a column identifier',
    )
  })

  test('throws on anything that is not a column identifier', () => {
    expect.hasAssertions()

    Iterable.forEach(
      ['i.project_id; DROP TABLE issues', '(SELECT 1)', 'i.project_id OR 1=1', 'i.project_id, name', '', '1'],
      (bad) => {
        expect(() => visibleProjectSqlFragment(memberCtx, bad)).toThrow(/column identifier/u)
      },
    )
  })
})
