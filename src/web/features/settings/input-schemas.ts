import { Schema, String } from 'effect'

export const GroupViewSchema = Schema.Literals(['groups', 'members'])
export type GroupView = typeof GroupViewSchema.Type

const MAX_GROUP_NAME_LENGTH = 100
const MAX_GROUP_DESCRIPTION_LENGTH = 500
const MAX_TOKEN_NAME_LENGTH = 100
const MIN_TOKEN_LIFETIME_DAYS = 1
const MAX_TOKEN_LIFETIME_DAYS = 365

const required = (label: string, maximum = 200): Schema.String =>
  Schema.String.check(
    Schema.isMaxLength(maximum),
    Schema.makeFilter((value) => String.isNonEmpty(value.trim()) || `${label} is required.`),
  )
export const SettingsScopeFields = { workspaceSlug: required('Workspace') }
export const GroupNameFields = { name: required('Group name', MAX_GROUP_NAME_LENGTH) }
export const CreateGroupInputSchema = Schema.Struct({ ...SettingsScopeFields, ...GroupNameFields })
export const GroupIdentitySchema = Schema.Struct({
  ...SettingsScopeFields,
  groupId: required('Group'),
})
export const RenameGroupInputSchema = Schema.Struct({
  ...GroupIdentitySchema.fields,
  ...GroupNameFields,
})
export const GroupDescriptionInputSchema = Schema.Struct({
  ...GroupIdentitySchema.fields,
  description: Schema.String.check(Schema.isMaxLength(MAX_GROUP_DESCRIPTION_LENGTH)),
})
export const GroupMemberInputSchema = Schema.Struct({
  ...GroupIdentitySchema.fields,
  userId: required('Member'),
})
export const GrantRoleSchema = Schema.Literals(['viewer', 'member', 'admin'])
export const GroupProjectIdentitySchema = Schema.Struct({
  ...GroupIdentitySchema.fields,
  projectId: required('Project'),
})
export const GroupGrantInputSchema = Schema.Struct({
  ...GroupProjectIdentitySchema.fields,
  role: GrantRoleSchema,
})
export const CreateTokenInputSchema = Schema.Struct({
  ...SettingsScopeFields,
  name: required('Name', MAX_TOKEN_NAME_LENGTH),
  scope: Schema.Literals(['read', 'readwrite']),
  expiry: Schema.String.check(
    Schema.makeFilter(
      (value) =>
        String.isEmpty(value) ||
        (/^\d+$/u.test(value) &&
          Number(value) >= MIN_TOKEN_LIFETIME_DAYS &&
          Number(value) <= MAX_TOKEN_LIFETIME_DAYS) ||
        `Expiry must be a whole number from ${MIN_TOKEN_LIFETIME_DAYS} to ${MAX_TOKEN_LIFETIME_DAYS}, or blank.`,
    ),
  ),
})
export const TokenIdentitySchema = Schema.Struct({
  ...SettingsScopeFields,
  tokenId: required('Token'),
})
export const ConnectorIdentitySchema = Schema.Struct({
  ...SettingsScopeFields,
  connectorId: required('Connector'),
})
export const NewTokenSchema = Schema.Struct({
  id: Schema.String,
  token: Schema.String,
  name: Schema.String,
  scopes: Schema.Array(Schema.String).pipe(Schema.mutable),
  expiresAt: Schema.NullOr(Schema.Finite),
})
