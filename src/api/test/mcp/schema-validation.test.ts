import { describe, expect, test } from 'vite-plus/test'

import { validateToolArgs } from '#api/mcp/validate-args.ts'

import type { ArgumentSchema } from './arg-validation-scenario-fixture.ts'

describe('validateToolArgs against the registered input schema', () => {
  const schema: ArgumentSchema = {
    type: 'object',
    properties: {
      status: { type: 'string', enum: ['todo', 'done'] },
      assigneeId: { type: 'string', nullable: true },
      labels: { type: 'array', items: { type: 'string' }, maxItems: 2 },
      limit: { type: 'integer', minimum: 1 },
      title: { type: 'string', minLength: 1, maxLength: 5 },
    },
    required: ['status'],
  }

  test('accepts valid args, null for nullable fields, and undeclared extras', () => {
    expect(
      validateToolArgs(schema, {
        status: 'todo',
        // oxlint-disable-next-line unicorn/no-null -- Validate an explicitly nullable assignee in a supplied argument object.
        assigneeId: null,
        labels: ['a'],
        limit: 3,
        // oxlint-disable-next-line unicorn/no-null -- An undeclared extra field must accept an explicit JSON null.
        extra: null,
      }),
    ).toStrictEqual([])
  })

  test('reports enum, item, length, integer and minimum violations with paths', () => {
    const issues = validateToolArgs(schema, {
      status: 'nope',
      labels: ['a', 2, 'c'],
      limit: 1.5,
      title: 'toolong',
    })
    const paths = issues.map((issue) => issue.path).toSorted()
    expect(paths).toStrictEqual(['labels', 'labels[1]', 'limit', 'status', 'title'])
  })

  test('preserves optional nullish values while required fields use property presence and declared type', () => {
    expect(
      // oxlint-disable-next-line unicorn/no-null -- Optional nullish fields must pass validation even when present.
      validateToolArgs(schema, { status: 'done', assigneeId: null, labels: null, title: null, limit: '3' }),
    ).toStrictEqual([])
    expect(validateToolArgs({ properties: { flag: { type: 'boolean' } } }, { flag: 'true' })).toStrictEqual([])
    // oxlint-disable-next-line unicorn/no-null -- Required status is present but violates its declared string type.
    expect(validateToolArgs(schema, { status: null }).map((issue) => issue.path)).toStrictEqual(['status'])
    expect(validateToolArgs(schema, { status: undefined })).toStrictEqual([
      { path: 'status', message: 'must be string, got undefined' },
    ])
    expect(validateToolArgs(schema, { status: 'todo', title: undefined })).toStrictEqual([])
  })

  test('distinguishes a present nullable field from an omitted required key', () => {
    const requiredNullable: ArgumentSchema = {
      type: 'object',
      properties: { value: { type: 'string', nullable: true } },
      required: ['value'],
    }
    // oxlint-disable-next-line unicorn/no-null -- A required nullable key is present, unlike an omitted key.
    expect(validateToolArgs(requiredNullable, { value: null })).toStrictEqual([])
    expect(validateToolArgs(requiredNullable, {})).toStrictEqual([{ path: 'value', message: 'is required' }])
  })

  test('validates optional numeric limits only when supplied', () => {
    expect(validateToolArgs(schema, { status: 'todo', limit: 'ten' }).map((issue) => issue.path)).toStrictEqual([
      'limit',
    ])
    expect(validateToolArgs(schema, { status: 'todo' })).toStrictEqual([])
  })
})
