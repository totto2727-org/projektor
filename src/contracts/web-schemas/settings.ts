import { Schema } from 'effect'

import { structInOrder } from '#contracts/ordered-schema.ts'

const array = <S extends Schema.Constraint>(schema: S): Schema.mutable<Schema.$Array<S>> =>
  Schema.Array(schema).pipe(Schema.mutable)

export const GroupSchema = structInOrder([
  ['id', Schema.String],
  ['name', Schema.String],
  ['description', Schema.optionalKey(Schema.String)],
  ['memberCount', Schema.Finite],
  ['grantCount', Schema.Finite],
])
export const GroupsSchema = array(GroupSchema)

const GroupGrantRoleSchema = Schema.Literals(['viewer', 'member', 'admin'])
/** GET detail does not contain list aggregate columns. Derive counts after decoding. */
export const GroupDetailSchema = structInOrder([
  ['id', Schema.String],
  ['name', Schema.String],
  ['description', Schema.optionalKey(Schema.String)],
  [
    'members',
    array(
      structInOrder([
        ['userId', Schema.String],
        ['email', Schema.String],
        ['name', Schema.String],
      ]),
    ),
  ],
  [
    'grants',
    array(
      structInOrder([
        ['projectId', Schema.String],
        ['projectName', Schema.String],
        ['projectKey', Schema.String],
        ['role', GroupGrantRoleSchema],
      ]),
    ),
  ],
])
const WorkspaceMembersSchema = array(
  structInOrder([
    ['id', Schema.String],
    ['email', Schema.String],
    ['name', Schema.String],
    ['role', Schema.String],
  ]),
)

const MemberGroupSchema = Schema.Struct({ id: Schema.String, name: Schema.String })
export const MemberGroupsSchema = array(
  structInOrder([
    ['userId', Schema.String],
    ['groups', array(MemberGroupSchema)],
  ]),
)
export const ProjectsSchema = array(
  structInOrder([
    ['id', Schema.String],
    ['name', Schema.String],
    ['key', Schema.String],
    ['workspace_slug', Schema.String],
  ]),
)
export const TokenSchema = structInOrder([
  ['id', Schema.String],
  ['name', Schema.String],
  ['scopes', array(Schema.String)],
  ['lastUsedAt', Schema.optionalKey(Schema.Finite)],
  ['expiresAt', Schema.optionalKey(Schema.Finite)],
  ['createdAt', Schema.Finite],
])
export const TokensSchema = array(TokenSchema)
export const ConnectorSchema = structInOrder([
  ['id', Schema.String],
  ['client', Schema.String],
  ['clientId', Schema.String],
  ['scopes', array(Schema.String)],
  ['grantedAt', Schema.Finite],
  ['expiresAt', Schema.Finite],
])
export const ConnectorsSchema = array(ConnectorSchema)
export const SettingsGroupsSchema = structInOrder([
  ['groups', GroupsSchema],
  ['details', array(GroupDetailSchema)],
  ['members', WorkspaceMembersSchema],
  ['memberGroups', MemberGroupsSchema],
  ['projects', ProjectsSchema],
  ['role', Schema.String],
])
export const SettingsTokensSchema = structInOrder([
  ['tokens', TokensSchema],
  ['tokensDenied', Schema.Boolean],
  ['grants', ConnectorsSchema],
  ['mcpUrl', Schema.String],
])
export const NewTokenSchema = structInOrder([
  ['id', Schema.String],
  ['token', Schema.String],
  ['name', Schema.String],
  ['scopes', array(Schema.String)],
  ['expiresAt', Schema.optionalKey(Schema.Finite)],
])
export const CreatedGroupSchema = structInOrder([
  ['id', Schema.String],
  ['name', Schema.String],
  ['description', Schema.optionalKey(Schema.String)],
])
export const SettingsOkSchema = Schema.Struct({ ok: Schema.Literal(true) })
