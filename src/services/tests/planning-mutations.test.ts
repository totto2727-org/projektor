import { describe, expect, onTestFinished, test } from '@effect/vitest'

import { listCustomFieldDefs, updateCustomFieldDef } from '#commands/custom-fields.ts'
import { getSprint, updateSprint } from '#commands/sprints.ts'
import { listTaskStatuses, resolveStatus, updateTaskStatus } from '#commands/task-statuses.ts'
import { listTaskTypes, updateTaskType } from '#commands/task-types.ts'
import type { ServiceCtx } from '#commands/types.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { inMemoryKV, inMemoryR2 } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

const fixture = (): ServiceCtx => {
  const { db, sqlite, close } = createTestDatabase()
  onTestFinished(close)
  sqlite.exec(`
    INSERT INTO workspaces (id,name,slug,created_at) VALUES ('w','Workspace','workspace',1);
    INSERT INTO projects (id,workspace_id,name,key,created_at,updated_at) VALUES ('p','w','Planning','PLAN',1,1);
    INSERT INTO sprints (id,workspace_id,project_id,name,goal,start_date,end_date,status,created_at,updated_at)
      VALUES ('s','w','p','Sprint','Goal',1,2,'planned',1,1);
    INSERT INTO task_types (id,workspace_id,key,name,color,icon) VALUES ('type','w','task','Task','red','check');
    INSERT INTO task_statuses (id,workspace_id,key,name,category,color,is_default)
      VALUES ('status','w','todo','Todo','todo','green',1);
    INSERT INTO custom_field_definitions (id,workspace_id,key,label,type,options,created_at)
      VALUES ('field','w','size','Size','select','["small"]',1);
  `)
  return { db, kv: inMemoryKV(), r2: inMemoryR2(), workspaceId: 'w', userId: 'owner', role: 'owner' }
}

describe('planning updates and optional metadata', () => {
  test('changes only named sprint fields and keeps an explicit zero date', async () => {
    const ctx = fixture()

    await expect(runTestEffect(updateSprint(ctx, 's', { goal: 'Other', clear: ['goal'] }))).rejects.toMatchObject({
      kind: 'validation',
    })
    await expect(runTestEffect(updateSprint(ctx, 's', { goal: undefined }))).rejects.toMatchObject({
      kind: 'validation',
    })
    await expect(runTestEffect(getSprint(ctx, 's'))).resolves.toMatchObject({ goal: 'Goal', startDate: 1, endDate: 2 })

    await runTestEffect(updateSprint(ctx, 's', { startDate: 0, clear: ['goal'] }))
    const sprint = await runTestEffect(getSprint(ctx, 's'))

    expect(sprint).toMatchObject({ startDate: 0, endDate: 2 })
    expect(sprint).not.toHaveProperty('goal')
  })

  test('clears only named taxonomy metadata and refreshes the cached catalog', async () => {
    const ctx = fixture()
    const catalog = Promise.all([runTestEffect(listTaskTypes(ctx)), runTestEffect(listTaskStatuses(ctx))])

    await expect(catalog).resolves.toMatchObject([[{ color: 'red', icon: 'check' }], [{ color: 'green' }]])

    await runTestEffect(updateTaskType(ctx, 'type', { clear: ['color'] }))
    await runTestEffect(updateTaskStatus(ctx, 'status', { name: 'Ready', clear: ['color'] }))

    const [type] = await runTestEffect(listTaskTypes(ctx))
    const [status] = await runTestEffect(listTaskStatuses(ctx))

    expect(type).toMatchObject({ icon: 'check' })
    expect(type).not.toHaveProperty('color')
    expect(status).toMatchObject({ name: 'Ready' })
    expect(status).not.toHaveProperty('color')
  })

  test('keeps custom field options on a label update and removes them on an empty list', async () => {
    const ctx = fixture()
    await runTestEffect(updateCustomFieldDef(ctx, 'field', { label: 'Sizes' }))

    await expect(runTestEffect(listCustomFieldDefs(ctx))).resolves.toMatchObject([
      { label: 'Sizes', options: ['small'] },
    ])

    await runTestEffect(updateCustomFieldDef(ctx, 'field', { options: [] }))

    const [field] = await runTestEffect(listCustomFieldDefs(ctx))

    expect(field).toMatchObject({ label: 'Sizes' })
    expect(field).not.toHaveProperty('options')
    expect(field).not.toHaveProperty('projectId')
  })

  test('resolves the default taxonomy but explicitly detaches to an unbacked status key', async () => {
    const ctx = fixture()

    await expect(resolveStatus(ctx, { legacyOnly: false })).resolves.toStrictEqual({
      id: 'status',
      key: 'todo',
      category: 'todo',
      isReviewStep: false,
    })
    await expect(resolveStatus(ctx, { legacyStatus: 'todo', legacyOnly: true })).resolves.toStrictEqual({
      key: 'todo',
      isReviewStep: false,
    })
  })
})
