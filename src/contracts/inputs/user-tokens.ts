import { Schema } from 'effect'

import { ScopeSchema } from '#contracts/auth-scopes.ts'

import { PositiveInt, UuidSchema, structInOrder } from './common.ts'

const MAX_TOKEN_NAME_LENGTH = 100
const TokenName = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_TOKEN_NAME_LENGTH))

export const CreateUserTokenSchema = structInOrder([
  ['name', TokenName],
  // Optional: omit for a user-scoped token (works across all the user's workspaces)
  ['workspaceId', Schema.optionalKey(UuidSchema)],
  ['scopes', Schema.NonEmptyArray(ScopeSchema)],
  ['expiresAt', Schema.optionalKey(PositiveInt)],
])
