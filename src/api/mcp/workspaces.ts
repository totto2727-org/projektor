import { Effect } from 'effect'
import { flattenError } from 'zod'

import { apiReply } from '#api/services/reply.ts'
import type { ApiEffect } from '#api/services/reply.ts'
import {
  deleteWorkspace,
  getWorkspaceBrand,
  getWorkspaceWithMembers,
  inviteMember,
  removeMember,
  updateMemberRole,
  updateWorkspace,
  updateWorkspaceBrand,
} from '#api/services/workspaces.ts'
import { ApiWorkspace } from '#contracts/api-auth.ts'
import { ApiResults } from '#contracts/api-results.ts'
import { ValidationError } from '#contracts/errors.ts'
import { WORKSPACE_BRAND_FIELDS } from '#contracts/inputs/workspace-brand.ts'
import { DeleteWorkspaceInput } from '#contracts/inputs/workspaces.ts'

import { CREATE, DESTRUCTIVE, IDEMPOTENT_WRITE, PLAIN_WRITE, READ } from './annotations.ts'
import {
  objectInputSchema,
  requiredObjectInputSchema,
  describedInputProperty,
  requireStringArgument,
} from './input-schema.ts'
import type { MCPTool, PluginContext } from './types.ts'

const currentWorkspace = function currentWorkspace(ctx: PluginContext): ApiEffect<typeof ApiWorkspace.Type> {
  return apiReply(ApiWorkspace, ctx.core.apiResolveWorkspace(ctx.actor, { kind: 'id', value: ctx.workspaceId }))
}

const currentWorkspaceSlug = function currentWorkspaceSlug(ctx: PluginContext): ApiEffect<string> {
  return Effect.map(currentWorkspace(ctx), (result) => result.slug)
}

export const workspacesTools: MCPTool[] = [
  {
    annotations: READ,
    description: 'List all workspaces the authenticated user belongs to, with their role in each',
    handler(_input, ctx) {
      return apiReply(ApiResults.apiListWorkspaces, ctx.core.apiListWorkspaces(ctx.actor))
    },
    inputSchema: objectInputSchema(),
    name: 'list_workspaces',
  },
  {
    annotations: CREATE,
    description:
      'Create a new workspace and add the caller as owner. Seeds default task types, statuses, and custom fields.',
    handler(input, ctx) {
      return apiReply(ApiResults.apiCreateWorkspace, ctx.core.apiCreateWorkspace(ctx.actor, input))
    },
    inputSchema: requiredObjectInputSchema(['slug', 'name'], {
      slug: describedInputProperty('string', 'URL-safe identifier for the workspace (e.g. "my-team")'),
      name: describedInputProperty('string', 'Human-readable display name for the workspace'),
    }),
    name: 'create_workspace',
  },
  {
    annotations: DESTRUCTIVE,
    description:
      'Permanently delete a workspace. Owner-only. The default workspace cannot be deleted. ' +
      'All projects must be removed first.',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const parsed = DeleteWorkspaceInput.safeParse(input)
        if (!parsed.success) {
          return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
        }
        const { workspaceSlug } = parsed.data

        /*
         * PROJ-884: only the workspace named in the MCP URL (ctx.workspaceId, set by
         * middleware) can be deleted. Never retarget ctx at a slug-resolved workspace —
         * ctx.role and token confinement belong to the URL's workspace, not the target.
         * deleteWorkspace 404s when workspaceSlug isn't ctx's workspace.
         */
        const result = yield* deleteWorkspace(ctx, workspaceSlug, 'projektor')
        return result
      })
    },
    inputSchema: requiredObjectInputSchema(['workspaceSlug'], {
      workspaceSlug: describedInputProperty('string', 'Slug of the workspace to delete'),
    }),
    name: 'delete_workspace',
  },
  {
    annotations: IDEMPOTENT_WRITE,
    description: 'Rename the current workspace. Admin+ only.',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const result = yield* updateWorkspace(ctx, input)
        return result
      })
    },
    inputSchema: requiredObjectInputSchema(['name'], {
      name: describedInputProperty('string', 'New display name for the workspace'),
    }),
    name: 'update_workspace',
  },
  {
    annotations: READ,
    description: 'List all members of the current workspace with their roles',
    handler(_input, ctx) {
      return Effect.gen(function* () {
        const ws = yield* currentWorkspace(ctx)
        const result = yield* getWorkspaceWithMembers(ctx, ws)
        return result.members
      })
    },
    inputSchema: objectInputSchema(),
    name: 'list_members',
  },
  {
    annotations: PLAIN_WRITE,
    description:
      'Invite a user to the workspace by email. Admin+ only. Creates the user record if they do not exist yet.',
    handler(input, ctx) {
      return inviteMember(ctx, input)
    },
    inputSchema: requiredObjectInputSchema(['email', 'role'], {
      email: describedInputProperty('string', 'Email address of the user to invite'),
      role: {
        type: 'string',
        enum: ['owner', 'admin', 'member', 'viewer'],
        description: 'Role to assign to the invited user',
      },
    }),
    name: 'invite_member',
  },
  {
    annotations: DESTRUCTIVE,
    description: 'Remove a member from the workspace. Owner only. Cannot remove yourself.',
    handler(input, ctx) {
      return removeMember(ctx, requireStringArgument(input.userId, 'userId'))
    },
    inputSchema: requiredObjectInputSchema(['userId'], {
      userId: describedInputProperty('string', 'ID of the user to remove'),
    }),
    name: 'remove_member',
  },
  {
    annotations: DESTRUCTIVE,
    description: "Change a workspace member's role. Owner only.",
    handler(input, ctx) {
      const { userId, role } = input
      return updateMemberRole(ctx, requireStringArgument(userId, 'userId'), { role })
    },
    inputSchema: requiredObjectInputSchema(['userId', 'role'], {
      userId: describedInputProperty('string', 'ID of the user whose role to change'),
      role: { type: 'string', enum: ['owner', 'admin', 'member', 'viewer'], description: 'New role to assign' },
    }),
    name: 'update_member_role',
  },
  {
    annotations: READ,
    description:
      "Get the current workspace's white-label branding overrides (display name, accent colors, logo, font). Unset fields are omitted.",
    handler(_input, ctx) {
      return Effect.gen(function* () {
        return yield* getWorkspaceBrand(ctx, yield* currentWorkspaceSlug(ctx))
      })
    },
    inputSchema: objectInputSchema(),
    name: 'get_workspace_brand',
  },
  {
    annotations: IDEMPOTENT_WRITE,
    description:
      "Update the current workspace's white-label branding overrides. Admin+ only. List fields in clear to restore their deployment defaults. Leave a field out to keep it unchanged.",
    handler(input, ctx) {
      return Effect.gen(function* () {
        return yield* updateWorkspaceBrand(ctx, yield* currentWorkspaceSlug(ctx), input)
      })
    },
    inputSchema: objectInputSchema({
      displayName: { type: 'string', description: 'Workspace display name override' },
      accent: { type: 'string', description: 'Accent color as a hex string, e.g. #ff8800' },
      onAccent: {
        type: 'string',
        description: 'Text/icon color to use on top of the accent color, as a hex string',
      },
      fontFamily: { type: 'string', description: 'CSS font-family override' },
      fontUrl: { type: 'string', description: 'URL of a stylesheet defining fontFamily' },
      clear: {
        type: 'array',
        items: { type: 'string', enum: WORKSPACE_BRAND_FIELDS },
        description: 'Overrides to clear and return to deployment defaults',
      },
    }),
    name: 'update_workspace_brand',
  },
]
