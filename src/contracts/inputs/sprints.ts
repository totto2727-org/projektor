import { Predicate } from 'effect'
import { z } from 'zod'

import { objectInOrder } from './common.ts'

const MAX_NAME_LENGTH = 255
const MAX_GOAL_LENGTH = 2000
const MAX_MOVE_ISSUES = 500

export const SPRINT_CLEAR_FIELDS = ['goal', 'startDate', 'endDate'] as const

const SprintStatusEnum = z.enum(['planned', 'active', 'completed'])

export const ListSprintsSchema = z.object({
  projectId: z.uuid(),
})

export const CreateSprintSchema = objectInOrder([
  ['projectId', z.uuid()],
  ['name', z.string().nonempty().max(MAX_NAME_LENGTH)],
  ['goal', z.string().max(MAX_GOAL_LENGTH).optional()],
  ['startDate', z.number().int().optional()],
  ['endDate', z.number().int().optional()],
])

export const UpdateSprintSchema = objectInOrder([
  ['name', z.string().nonempty().max(MAX_NAME_LENGTH).optional()],
  ['goal', z.string().max(MAX_GOAL_LENGTH).optional()],
  ['status', SprintStatusEnum.optional()],
  ['startDate', z.number().int().optional()],
  ['endDate', z.number().int().optional()],
  ['clear', z.array(z.enum(SPRINT_CLEAR_FIELDS)).nonempty().max(SPRINT_CLEAR_FIELDS.length).optional()],
])
  .refine((input) => Object.values(input).some((value) => Predicate.isNotNullish(value)), {
    message: 'Nothing to update',
  })
  .refine(({ clear, ...values }) => !(clear ?? []).some((field) => Predicate.isNotNullish(values[field])), {
    message: 'A field cannot be set and cleared in the same update',
    path: ['clear'],
  })

export const MoveIssuesToSprintSchema = z.object({
  issueIds: z.array(z.uuid()).nonempty().max(MAX_MOVE_ISSUES),
  sprintId: z.uuid(),
})
