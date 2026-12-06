import { z } from 'zod'

import { ScopeSchema } from '#contracts/auth-scopes.ts'

import { objectInOrder, PATH_SLUG_ERROR, PathSlugPattern, RoleEnum } from './common.ts'

const MAX_WORKSPACE_NAME_LENGTH = 100
const MIN_SLUG_LENGTH = 2
const MAX_SLUG_LENGTH = 50
const MAX_TOKEN_NAME_LENGTH = 100
const MIN_TOKEN_LIFETIME_DAYS = 1
const MAX_TOKEN_LIFETIME_DAYS = 365

export const CreateWorkspaceSchema = z.object({
  name: z.string().nonempty().max(MAX_WORKSPACE_NAME_LENGTH),
  slug: z.string().min(MIN_SLUG_LENGTH).max(MAX_SLUG_LENGTH).regex(PathSlugPattern, PATH_SLUG_ERROR),
})

export const UpdateWorkspaceSchema = z.object({
  name: z.string().nonempty().max(MAX_WORKSPACE_NAME_LENGTH),
})

export const InviteMemberSchema = z.object({
  email: z.email(),
  role: RoleEnum.default('member'),
})

export const UpdateRoleSchema = z.object({
  role: RoleEnum,
})

export const CreateTokenSchema = objectInOrder([
  ['name', z.string().nonempty().max(MAX_TOKEN_NAME_LENGTH)],
  ['scopes', z.array(ScopeSchema).nonempty().default(['read', 'write'])],
  ['expiresInDays', z.number().int().min(MIN_TOKEN_LIFETIME_DAYS).max(MAX_TOKEN_LIFETIME_DAYS).optional()],
])

export const DeleteWorkspaceInput = z.object({
  workspaceSlug: z.string(),
})
