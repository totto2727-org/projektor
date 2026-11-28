import { Iterable } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { shapeIssue, splitShapeOpts } from '#api/mcp/serialize.ts'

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
  // oxlint-disable-next-line unicorn/no-null -- The raw issue row carries SQL NULL for parent_id so the serializer can distinguish omitted fields from requested ones.
  parent_id: null,
  // oxlint-disable-next-line unicorn/no-null -- The raw issue row carries SQL NULL for assignee_id so the serializer can distinguish omitted fields from requested ones.
  assignee_id: null,
  // oxlint-disable-next-line unicorn/no-null -- The raw issue row carries SQL NULL for assignee_name so the serializer can distinguish omitted fields from requested ones.
  assignee_name: null,
  type_id: 't',
  type_key: 'bug',
  type_name: 'Bug',
  status_id: 's',
  status_key: 'todo',
  status_name: 'Todo',
  status_category: 'todo',
  created_by_id: 'u',
  // oxlint-disable-next-line unicorn/no-null -- The raw issue row carries SQL NULL for author_kind so the serializer can distinguish omitted fields from requested ones.
  author_kind: null,
  needs_audit: false,
  // oxlint-disable-next-line unicorn/no-null -- The raw issue row carries SQL NULL for completed_at so the serializer can distinguish omitted fields from requested ones.
  completed_at: null,
  // oxlint-disable-next-line unicorn/no-null -- The raw issue row carries SQL NULL for sprint_id so the serializer can distinguish omitted fields from requested ones.
  sprint_id: null,
  created_at: 1,
  updated_at: 2,
  project_key: 'PROJ',
  project_name: 'Projektor',
  links: [],
  customFields: [],
}

describe('covers PROJ-891: serializer (unit)', () => {
  test('full view drops nulls, empty arrays, false defaults and internal ids; parses labels; adds ref/type', () => {
    expect.hasAssertions()
    const out = shapeIssue(raw, {})
    expect(out.ref).toBe('PROJ-7')
    expect(out.type).toBe('bug')
    expect(out.labels).toStrictEqual(['a', 'b'])
    Iterable.forEach(
      [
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
      ],
      (field) => {
        expect(out).not.toHaveProperty(field)
      },
    )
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

  test('verbose returns the raw row; fields picks (incl. derived ref) with null for absent values', () => {
    expect(shapeIssue(raw, { verbose: true })).toBe(raw)
    expect(shapeIssue(raw, { fields: ['ref', 'assignee_id', 'updated'] })).toStrictEqual({
      // oxlint-disable-next-line unicorn/no-null -- The raw issue row carries SQL NULL for assignee_id so the serializer can distinguish omitted fields from requested ones.
      assignee_id: null,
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
})
