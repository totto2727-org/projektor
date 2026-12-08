import { Effect } from 'effect'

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

import { CREATE, DESTRUCTIVE, IDEMPOTENT_WRITE, PLAIN_WRITE, READ } from './annotations.ts'
import {
  objectInputSchema,
  requiredObjectInputSchema,
  describedInputProperty,
  requireStringArgument,
} from './input-schema.ts'
import type { MCPTool } from './types.ts'

export const groupsTools: MCPTool[] = [
  {
    annotations: READ,
    description:
      'List access groups. Owner/admin see all groups in the workspace; other members see only groups they belong to.',
    handler(_input, ctx) {
      return listGroups(ctx)
    },
    inputSchema: objectInputSchema(),
    name: 'list_groups',
  },
  {
    annotations: READ,
    description: 'Get an access group with its members and project grants',
    handler(input, ctx) {
      return getGroup(ctx, requireStringArgument(input.id, 'id'))
    },
    inputSchema: requiredObjectInputSchema(['id'], { id: describedInputProperty('string', 'Group ID') }),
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
    inputSchema: objectInputSchema(),
    name: 'list_member_groups',
  },
  {
    annotations: CREATE,
    description: 'Create an access group (owner/admin only)',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const result = yield* createGroup(ctx, input)
        return result
      })
    },
    inputSchema: requiredObjectInputSchema(['name'], {
      name: describedInputProperty('string', 'Group name, unique per workspace (max 100)'),
      description: describedInputProperty('string', 'Optional description (max 500 characters)'),
    }),
    name: 'create_group',
  },
  {
    annotations: IDEMPOTENT_WRITE,
    description: 'Rename an access group or change its description (owner/admin only)',
    handler(input, ctx) {
      const { id, ...fields } = input
      return updateGroup(ctx, requireStringArgument(id, 'id'), fields)
    },
    inputSchema: requiredObjectInputSchema(['id'], {
      id: describedInputProperty('string', 'Group ID'),
      name: describedInputProperty('string', 'New group name'),
      description: describedInputProperty('string', 'New description'),
      clear: {
        type: 'array',
        items: { type: 'string', enum: ['description'] },
        minItems: 1,
        maxItems: 1,
        description: 'Clear the existing description instead of setting a new one',
      },
    }),
    name: 'update_group',
  },
  {
    annotations: DESTRUCTIVE,
    description: 'Delete an access group; its memberships and project grants cascade (owner/admin only)',
    handler(input, ctx) {
      return deleteGroup(ctx, requireStringArgument(input.id, 'id'))
    },
    inputSchema: requiredObjectInputSchema(['id'], { id: describedInputProperty('string', 'Group ID') }),
    name: 'delete_group',
  },
  {
    annotations: PLAIN_WRITE,
    description: 'Add a workspace member to an access group (owner/admin only)',
    handler(input, ctx) {
      const { groupId, ...fields } = input
      return addGroupMember(ctx, requireStringArgument(groupId, 'groupId'), fields)
    },
    inputSchema: requiredObjectInputSchema(['groupId', 'userId'], {
      groupId: describedInputProperty('string', 'Group ID'),
      userId: describedInputProperty('string', 'User ID (must be a workspace member)'),
    }),
    name: 'add_group_member',
  },
  {
    annotations: DESTRUCTIVE,
    description: 'Remove a member from an access group (owner/admin only)',
    handler(input, ctx) {
      const groupId = requireStringArgument(input.groupId, 'groupId')
      const userId = requireStringArgument(input.userId, 'userId')
      return removeGroupMember(ctx, groupId, userId)
    },
    inputSchema: requiredObjectInputSchema(['groupId', 'userId'], {
      groupId: describedInputProperty('string', 'Group ID'),
      userId: describedInputProperty('string', 'User ID'),
    }),
    name: 'remove_group_member',
  },
  {
    annotations: IDEMPOTENT_WRITE,
    description:
      'Grant an access group a role on a project (upsert — changes the role if a grant already exists). Owner/admin only.',
    handler(input, ctx) {
      const { groupId, ...fields } = input
      return setGroupGrant(ctx, requireStringArgument(groupId, 'groupId'), fields)
    },
    inputSchema: requiredObjectInputSchema(['groupId', 'projectId', 'role'], {
      groupId: describedInputProperty('string', 'Group ID'),
      projectId: describedInputProperty('string', 'Project ID'),
      role: {
        type: 'string',
        enum: ['viewer', 'member', 'admin'],
        description: 'Role members of this group get inside the project',
      },
    }),
    name: 'set_group_grant',
  },
  {
    annotations: DESTRUCTIVE,
    description: "Remove an access group's grant on a project (owner/admin only)",
    handler(input, ctx) {
      const groupId = requireStringArgument(input.groupId, 'groupId')
      const projectId = requireStringArgument(input.projectId, 'projectId')
      return removeGroupGrant(ctx, groupId, projectId)
    },
    inputSchema: requiredObjectInputSchema(['groupId', 'projectId'], {
      groupId: describedInputProperty('string', 'Group ID'),
      projectId: describedInputProperty('string', 'Project ID'),
    }),
    name: 'remove_group_grant',
  },
]
