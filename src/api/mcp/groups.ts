import { Effect, Schema } from 'effect'

import {
  addGroupMember,
  createGroup,
  deleteGroup,
  getGroup,
  listGroups,
  listMemberGroups,
  removeGroupGrant,
  removeGroupMember,
  setGroupGrant,
  updateGroup,
} from '#api/services/groups.ts'
import { EMPTY_OBJECT_INPUT_SCHEMA, EntityIdSchema, decodeEffectWith } from '#contracts/inputs/common.ts'
import {
  AddGroupMemberSchema,
  CreateGroupSchema,
  SetGroupGrantSchema,
  UpdateGroupFields,
} from '#contracts/inputs/groups.ts'

import { CREATE, DESTRUCTIVE, IDEMPOTENT_WRITE, PLAIN_WRITE, READ } from './annotations.ts'
import type { MCPTool } from './types.ts'

const GroupIdInput = Schema.Struct({
  id: EntityIdSchema.annotate({ description: 'Group ID' }),
})
const UpdateGroupMcpInput = Schema.Struct({
  id: EntityIdSchema.annotate({ description: 'Group ID' }),
  ...UpdateGroupFields.fields,
})
const AddGroupMemberMcpInput = Schema.Struct({
  groupId: EntityIdSchema.annotate({ description: 'Group ID' }),
  ...AddGroupMemberSchema.fields,
})
const RemoveGroupMemberMcpInput = Schema.Struct({
  groupId: EntityIdSchema.annotate({ description: 'Group ID' }),
  userId: EntityIdSchema.annotate({ description: 'User ID' }),
})
const SetGroupGrantMcpInput = Schema.Struct({
  groupId: EntityIdSchema.annotate({ description: 'Group ID' }),
  ...SetGroupGrantSchema.fields,
})
const RemoveGroupGrantMcpInput = Schema.Struct({
  groupId: EntityIdSchema.annotate({ description: 'Group ID' }),
  projectId: EntityIdSchema.annotate({ description: 'Project ID' }),
})
const GroupIdKeyInput = Schema.Struct({
  groupId: EntityIdSchema.annotate({ description: 'Group ID' }),
})

const decodeGroupId = Schema.decodeUnknownResult(GroupIdInput)
const decodeGroupIdKey = Schema.decodeUnknownResult(GroupIdKeyInput)
const decodeRemoveGroupMember = Schema.decodeUnknownResult(RemoveGroupMemberMcpInput)
const decodeRemoveGroupGrant = Schema.decodeUnknownResult(RemoveGroupGrantMcpInput)

export const groupsTools: MCPTool[] = [
  {
    annotations: READ,
    description:
      'List access groups. Owner/admin see all groups in the workspace; other members see only groups they belong to.',
    handler(_input, ctx) {
      return listGroups(ctx)
    },
    inputSchema: EMPTY_OBJECT_INPUT_SCHEMA,
    name: 'list_groups',
  },
  {
    annotations: READ,
    description: 'Get an access group with its members and project grants',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id } = yield* decodeEffectWith(decodeGroupId, input)
        return yield* getGroup(ctx, id)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(GroupIdInput).schema,
    name: 'get_group',
  },
  {
    annotations: READ,
    description:
      'List every workspace member with the access groups they belong to (owner/admin only). ' +
      'Members with no groups appear with an empty list — the pending/default-deny state.',
    handler(_input, ctx) {
      return listMemberGroups(ctx)
    },
    inputSchema: EMPTY_OBJECT_INPUT_SCHEMA,
    name: 'list_member_groups',
  },
  {
    annotations: CREATE,
    description: 'Create an access group (owner/admin only)',
    handler(input, ctx) {
      return createGroup(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(CreateGroupSchema).schema,
    name: 'create_group',
  },
  {
    annotations: IDEMPOTENT_WRITE,
    description: 'Rename an access group or change its description (owner/admin only)',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id } = yield* decodeEffectWith(decodeGroupId, input)
        const { id: _id, ...fields } = input
        return yield* updateGroup(ctx, id, fields)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(UpdateGroupMcpInput).schema,
    name: 'update_group',
  },
  {
    annotations: DESTRUCTIVE,
    description: 'Delete an access group; its memberships and project grants cascade (owner/admin only)',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id } = yield* decodeEffectWith(decodeGroupId, input)
        return yield* deleteGroup(ctx, id)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(GroupIdInput).schema,
    name: 'delete_group',
  },
  {
    annotations: PLAIN_WRITE,
    description: 'Add a workspace member to an access group (owner/admin only)',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { groupId } = yield* decodeEffectWith(decodeGroupIdKey, input)
        const { groupId: _groupId, ...fields } = input
        return yield* addGroupMember(ctx, groupId, fields)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(AddGroupMemberMcpInput).schema,
    name: 'add_group_member',
  },
  {
    annotations: DESTRUCTIVE,
    description: 'Remove a member from an access group (owner/admin only)',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { groupId, userId } = yield* decodeEffectWith(decodeRemoveGroupMember, input)
        return yield* removeGroupMember(ctx, groupId, userId)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(RemoveGroupMemberMcpInput).schema,
    name: 'remove_group_member',
  },
  {
    annotations: IDEMPOTENT_WRITE,
    description:
      'Grant an access group a role on a project (upsert — changes the role if a grant already exists). Owner/admin only.',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { groupId } = yield* decodeEffectWith(decodeGroupIdKey, input)
        const { groupId: _groupId, ...fields } = input
        return yield* setGroupGrant(ctx, groupId, fields)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(SetGroupGrantMcpInput).schema,
    name: 'set_group_grant',
  },
  {
    annotations: DESTRUCTIVE,
    description: "Remove an access group's grant on a project (owner/admin only)",
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { groupId, projectId } = yield* decodeEffectWith(decodeRemoveGroupGrant, input)
        return yield* removeGroupGrant(ctx, groupId, projectId)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(RemoveGroupGrantMcpInput).schema,
    name: 'remove_group_grant',
  },
]
