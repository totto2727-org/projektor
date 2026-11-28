import { describe, expect, test } from 'vite-plus/test'

import { actionFixture, formData } from '@/features/planning/action-test-fixture.ts'

const { createProject, updateDescription, archiveProject } = await import('./actions.ts')

describe('project native forms invoke real shared commands', () => {
  test('creates a project with a blank optional description through the unchanged domain schema', async () => {
    const testFixture = actionFixture()
    const result = await testFixture.invoke(
      createProject,
      // oxlint-disable-next-line unicorn/no-null -- Native action state starts with an explicit null previous result.
      null,
      formData({ workspaceSlug: 'alpha', name: 'New project', key: 'NEW', description: '' }),
    )
    const project = testFixture.sqlite
      .prepare("SELECT id,name,key,description FROM projects WHERE key='NEW' AND typeof(id)='text'")
      .get()
    expect(result).toMatchObject({
      ok: true,
      value: { id: project?.id, key: 'NEW', name: 'New project', slug: 'new-project' },
    })
    expect(project).toMatchObject({ description: '', key: 'NEW', name: 'New project' })
    expect(testFixture.transport).not.toHaveBeenCalled()
    expect(testFixture.invalidated).toHaveBeenCalledOnce()
  })

  test('clears the description with an accepted empty string rather than unsupported null', async () => {
    const testFixture = actionFixture()
    testFixture.sqlite.exec("UPDATE projects SET description='Existing' WHERE id='p1'")
    await expect(
      testFixture.invoke(
        updateDescription,
        // oxlint-disable-next-line unicorn/no-null -- Native action state starts with an explicit null previous result.
        null,
        formData({ workspaceSlug: 'alpha', projectId: 'p1', description: '' }),
      ),
    ).resolves.toStrictEqual({ ok: true, value: { ok: true } })
    expect(testFixture.sqlite.prepare("SELECT description FROM projects WHERE id='p1'").get()?.description).toBe('')
    expect(testFixture.transport).not.toHaveBeenCalled()
  })
})

describe('project archive and authorization', () => {
  test('archives and restores after resolving the actual D1 project catalog', async () => {
    const testFixture = actionFixture()
    await expect(
      testFixture.invoke(archiveProject, { workspaceSlug: 'alpha', projectId: 'p1', archived: true }),
    ).resolves.toStrictEqual({
      ok: true,
      value: { ok: true },
    })
    expect(testFixture.sqlite.prepare("SELECT archived_at FROM projects WHERE id='p1'").get()?.archived_at).toBeTypeOf(
      'number',
    )
    await expect(
      testFixture.invoke(archiveProject, { workspaceSlug: 'alpha', projectId: 'p1', archived: false }),
    ).resolves.toStrictEqual({
      ok: true,
      value: { ok: true },
    })
    expect(testFixture.sqlite.prepare("SELECT archived_at FROM projects WHERE id='p1'").get()?.archived_at).toBeNull()
    expect(testFixture.transport).not.toHaveBeenCalled()
  })

  test('rejects a foreign project from real D1 before the mutation', async () => {
    const testFixture = actionFixture()
    await expect(
      testFixture.invoke(archiveProject, { workspaceSlug: 'alpha', projectId: 'foreign', archived: true }),
    ).resolves.toMatchObject({ ok: false, status: 404 })
    expect(
      testFixture.sqlite.prepare("SELECT archived_at FROM projects WHERE id='foreign'").get()?.archived_at,
    ).toBeNull()
    expect(testFixture.transport).not.toHaveBeenCalled()
  })

  test('rejects leading-digit project keys before execution', async () => {
    const testFixture = actionFixture()
    await expect(
      testFixture.invoke(
        createProject,
        // oxlint-disable-next-line unicorn/no-null -- Native action state starts with an explicit null previous result.
        null,
        formData({ workspaceSlug: 'alpha', name: 'Invalid key', key: '1BAD', description: '' }),
      ),
    ).rejects.toBeDefined()
    expect(testFixture.transport).not.toHaveBeenCalled()
  })
})

describe('project administration and conflicts', () => {
  test('preserves workspace-admin mutation authority even for a granted project member', async () => {
    const testFixture = actionFixture()
    testFixture.sqlite.exec(
      "UPDATE workspace_members SET role='member' WHERE user_id='u1'; INSERT INTO user_groups (id,workspace_id,name,created_at) VALUES ('g1','w1','Team',1); INSERT INTO user_group_members (group_id,user_id,added_by,added_at) VALUES ('g1','u1','u1',1); INSERT INTO group_project_grants (group_id,project_id,role) VALUES ('g1','p1','admin');",
    )
    await expect(
      testFixture.invoke(
        updateDescription,
        // oxlint-disable-next-line unicorn/no-null -- Native action state starts with an explicit null previous result.
        null,
        formData({ workspaceSlug: 'alpha', projectId: 'p1', description: 'Denied' }),
      ),
    ).resolves.toMatchObject({ ok: false, status: 403 })
    expect(testFixture.sqlite.prepare("SELECT description FROM projects WHERE id='p1'").get()?.description).toBeNull()
  })

  test('serializes a real duplicate-key conflict and invalidates without an API transport', async () => {
    const testFixture = actionFixture()
    await expect(
      testFixture.invoke(
        createProject,
        // oxlint-disable-next-line unicorn/no-null -- Native action state starts with an explicit null previous result.
        null,
        formData({ workspaceSlug: 'alpha', name: 'Duplicate', key: 'PROJ', description: '' }),
      ),
    ).resolves.toMatchObject({ ok: false, status: 409 })
    expect(testFixture.invalidated).toHaveBeenCalledOnce()
    expect(testFixture.transport).not.toHaveBeenCalled()
  })
})
