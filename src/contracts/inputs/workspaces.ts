import { Effect, Schema } from 'effect'

import { ScopeSchema } from '#contracts/auth-scopes.ts'

import { EmailSchema, PATH_SLUG_ERROR, PathSlugPattern, RoleSchema, structInOrder } from './common.ts'

const MAX_WORKSPACE_NAME_LENGTH = 100
const MIN_SLUG_LENGTH = 2
const MAX_SLUG_LENGTH = 50
const MAX_TOKEN_NAME_LENGTH = 100
const MIN_TOKEN_LIFETIME_DAYS = 1
const MAX_TOKEN_LIFETIME_DAYS = 365

const WorkspaceName = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_WORKSPACE_NAME_LENGTH))
const WorkspaceSlug = Schema.String.check(
  Schema.isMinLength(MIN_SLUG_LENGTH),
  Schema.isMaxLength(MAX_SLUG_LENGTH),
  Schema.isPattern(PathSlugPattern, { message: PATH_SLUG_ERROR }),
)
const TokenName = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_TOKEN_NAME_LENGTH))
const TokenLifetimeDays = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(MIN_TOKEN_LIFETIME_DAYS),
  Schema.isLessThanOrEqualTo(MAX_TOKEN_LIFETIME_DAYS),
)
const DefaultScopes = Schema.NonEmptyArray(ScopeSchema).pipe(
  Schema.withDecodingDefaultKey(Effect.succeed(['read', 'write'] as const)),
)

export const CreateWorkspaceSchema = Schema.Struct({
  name: WorkspaceName.annotate({ description: 'Human-readable display name for the workspace' }),
  slug: WorkspaceSlug.annotate({ description: 'URL-safe identifier for the workspace (e.g. "my-team")' }),
})

export const UpdateWorkspaceSchema = Schema.Struct({
  name: WorkspaceName.annotate({ description: 'New display name for the workspace' }),
})

const DefaultInviteRole = RoleSchema.annotate({ description: 'Role to assign to the invited user' }).pipe(
  Schema.withDecodingDefaultKey(Effect.succeed('member' as const)),
)

export const InviteMemberSchema = Schema.Struct({
  email: EmailSchema.annotate({ description: 'Email address of the user to invite' }),
  role: DefaultInviteRole,
})

export const UpdateRoleSchema = Schema.Struct({
  role: RoleSchema.annotate({ description: 'New role to assign' }),
})

export const CreateTokenSchema = structInOrder([
  ['name', TokenName],
  ['scopes', DefaultScopes],
  ['expiresInDays', Schema.optionalKey(TokenLifetimeDays)],
])

export const DeleteWorkspaceInput = Schema.Struct({
  workspaceSlug: Schema.String.annotate({ description: 'Slug of the workspace to delete' }),
})
