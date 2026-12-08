import { describe, expect, test } from '@effect/vitest'

import { runInOrder } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedFixture, seedMember, seedProject, seedUserToken, seedWorkspace } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'

describe('credential confinement for user-level operations', () => {
  test('workspace credentials see only their workspace in REST catalogs and auth bootstrap', async () => {
    const fixture = await seedFixture({ role: 'owner' })
    const other = await seedWorkspace()
    await seedMember(other.id, fixture.user.id, 'owner')
    const headers = authHeaders(fixture.token, fixture.workspace.slug)

    const catalog = await fetchNativeApi('http://localhost/api/workspaces', { headers })

    expect(catalog.status).toBe(200)

    const workspaces = await catalog.json<{ id: string }[]>()

    expect(workspaces.map((workspace) => workspace.id)).toStrictEqual([fixture.workspace.id])

    const bootstrap = await fetchNativeApi('http://localhost/auth/me', { headers })

    expect(bootstrap.status).toBe(200)

    const me = await bootstrap.json<{ workspaces: { id: string }[] }>()

    expect(me.workspaces.map((workspace) => workspace.id)).toStrictEqual([fixture.workspace.id])
  })

  test('workspace credentials only see projects in their workspace', async () => {
    const fixture = await seedFixture({ role: 'owner' })
    const other = await seedWorkspace()
    await seedMember(other.id, fixture.user.id, 'owner')
    const ownProject = await seedProject(fixture.workspace.id, 'OWN')
    const otherProject = await seedProject(other.id, 'OTHER')
    const headers = authHeaders(fixture.token, fixture.workspace.slug)
    const response = await fetchNativeApi('http://localhost/api/projects', { headers })

    expect(response.status).toBe(200)

    const projects = await response.json<{ id: string }[]>()

    expect(projects.map((project) => project.id)).toContain(ownProject.id)
    expect(projects.map((project) => project.id)).not.toContain(otherProject.id)
  })
})

describe('credential confinement for user-level operations (continued)', () => {
  test('user-scoped credentials retain access to their own cross-workspace catalog', async () => {
    const fixture = await seedFixture({ role: 'owner' })
    const other = await seedWorkspace()
    await seedMember(other.id, fixture.user.id, 'owner')
    const token = await seedUserToken(fixture.user.id)
    const response = await fetchNativeApi('http://localhost/api/workspaces', {
      headers: authHeaders(token, fixture.workspace.slug),
    })

    expect(response.status).toBe(200)

    const workspaces = await response.json<{ id: string }[]>()

    expect(workspaces.map((workspace) => workspace.id)).toStrictEqual(
      expect.arrayContaining([fixture.workspace.id, other.id]),
    )
  })

  test('workspace credentials cannot create an unconfined workspace', async () => {
    const fixture = await seedFixture({ role: 'owner' })
    const slug = `confined-${fixture.workspace.id}`
    const response = await fetchNativeApi(
      'http://localhost/api/workspaces',
      requestOptionsWithBody(
        'POST',
        authHeaders(fixture.token, fixture.workspace.slug),
        JSON.stringify({ name: 'Not authorized', slug }),
      ),
    )

    expect(response.status).toBe(403)
    await expect(env.DB.prepare('SELECT id FROM workspaces WHERE slug = ?').bind(slug).first()).resolves.toBeNull()
  })

  test('bearer credentials cannot list or revoke personal connectors', async () => {
    expect.hasAssertions()

    const fixture = await seedFixture({ role: 'owner' })
    const pat = await seedUserToken(fixture.user.id)
    await runInOrder([fixture.token, pat], async (token): Promise<void> => {
      await runInOrder(
        [
          ['GET', ''],
          ['DELETE', '/unknown-grant'],
        ] as const,
        async ([method, suffix]): Promise<void> => {
          const response = await fetchNativeApi(
            `http://localhost/api/workspaces/${fixture.workspace.slug}/connectors${suffix}`,
            {
              headers: authHeaders(token, fixture.workspace.slug),
              method,
            },
          )

          expect(response.status).toBe(403)
        },
      )
    })
  })
})
