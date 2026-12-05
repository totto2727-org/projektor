import { Predicate } from 'effect'
import { z } from 'zod'

import { objectInOrder } from './common.ts'

const MAX_NAME_LENGTH = 100
const MAX_DESCRIPTION_LENGTH = 500

// PROJ-311: grant roles are the per-project subset of workspace roles (no owner).
export const GrantRoleEnum = z.enum(['viewer', 'member', 'admin'])

export const CreateGroupSchema = objectInOrder([
  ['name', z.string().nonempty().max(MAX_NAME_LENGTH)],
  ['description', z.string().max(MAX_DESCRIPTION_LENGTH).optional()],
])

export const UpdateGroupSchema = objectInOrder([
  ['name', z.string().nonempty().max(MAX_NAME_LENGTH).optional()],
  ['description', z.string().max(MAX_DESCRIPTION_LENGTH).optional()],
  ['clear', z.tuple([z.literal('description')]).optional()],
])
  .refine((input) => Object.values(input).some((value) => Predicate.isNotNullish(value)), {
    message: 'Nothing to update',
  })
  .refine(({ clear, description }) => !clear || Predicate.isNullish(description), {
    message: 'Description cannot be set and cleared in the same update',
    path: ['clear'],
  })

export const AddGroupMemberSchema = z.object({
  userId: z.string().nonempty('userId is required'),
})

export const SetGroupGrantSchema = z.object({
  projectId: z.string().nonempty('projectId is required'),
  role: GrantRoleEnum,
})
