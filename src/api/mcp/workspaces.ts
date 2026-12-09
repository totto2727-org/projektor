import { Effect, Schema } from 'effect'
import { decodeCoreReply } from 'projektor/core-client'

import type { ApiEffect } from '#api/services/reply.ts'
import type { ApiServiceCtx } from '#api/services/types.ts'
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
import { EMPTY_OBJECT_INPUT_SCHEMA, RoleSchema, decodeEffectWith } from '#contracts/inputs/common.ts'
import { UpdateWorkspaceBrandSchema } from '#contracts/inputs/workspace-brand.ts'
import {
  CreateWorkspaceSchema,
  DeleteWorkspaceInput,
  InviteMemberSchema,
  UpdateWorkspaceSchema,
} from '#contracts/inputs/workspaces.ts'

import { CREATE, DESTRUCTIVE, IDEMPOTENT_WRITE, PLAIN_WRITE, READ } from './annotations.ts'
import type { MCPTool } from './types.ts'

const RemoveMemberInput = Schema.Struct({
  userId: Schema.String.annotate({ description: 'ID of the user to remove' }),
})

const UpdateMemberRoleInput = Schema.Struct({
  userId: Schema.String.annotate({ description: 'ID of the user whose role to change' }),
  role: RoleSchema.annotate({ description: 'New role to assign' }),
})

const decodeCreateWorkspace = Schema.decodeUnknownResult(CreateWorkspaceSchema)
const decodeDeleteWorkspace = Schema.decodeUnknownResult(DeleteWorkspaceInput)
const decodeRemoveMember = Schema.decodeUnknownResult(RemoveMemberInput)
const decodeUpdateMemberRole = Schema.decodeUnknownResult(UpdateMemberRoleInput)

const currentWorkspace = function currentWorkspace(ctx: ApiServiceCtx): ApiEffect<typeof ApiWorkspace.Type> {
  return decodeCoreReply(ApiWorkspace, ctx.core.apiResolveWorkspace(ctx.actor, { kind: 'id', value: ctx.workspaceId }))
}

const currentWorkspaceSlug = function currentWorkspaceSlug(ctx: ApiServiceCtx): ApiEffect<string> {
  return Effect.map(currentWorkspace(ctx), (result) => result.slug)
}

export const workspacesTools: MCPTool[] = [
  {
    annotations: READ,
    description: 'List all workspaces the authenticated user belongs to, with their role in each',
    handler(_input, ctx) {
      return decodeCoreReply(ApiResults.apiListWorkspaces, ctx.core.apiListWorkspaces(ctx.actor))
    },
    inputSchema: EMPTY_OBJECT_INPUT_SCHEMA,
    name: 'list_workspaces',
  },
  {
    annotations: CREATE,
    description:
      'Create a new workspace and add the caller as owner. Seeds default task types, statuses, and custom fields.',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const parsed = yield* decodeEffectWith(decodeCreateWorkspace, input)
        return yield* decodeCoreReply(ApiResults.apiCreateWorkspace, ctx.core.apiCreateWorkspace(ctx.actor, parsed))
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(CreateWorkspaceSchema).schema,
    name: 'create_workspace',
  },
  {
    annotations: DESTRUCTIVE,
    description:
      'Permanently delete a workspace. Owner-only. The default workspace cannot be deleted. ' +
      'All projects must be removed first.',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { workspaceSlug } = yield* decodeEffectWith(decodeDeleteWorkspace, input)

        /*
         * PROJ-884: only the workspace named in the MCP URL (ctx.workspaceId, set by
         * middleware) can be deleted. Never retarget ctx at a slug-resolved workspace —
         * ctx.role and token confinement belong to the URL's workspace, not the target.
         * deleteWorkspace 404s when workspaceSlug isn't ctx's workspace.
         */
        return yield* deleteWorkspace(ctx, workspaceSlug, 'projektor')
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(DeleteWorkspaceInput).schema,
    name: 'delete_workspace',
  },
  {
    annotations: IDEMPOTENT_WRITE,
    description: 'Rename the current workspace. Admin+ only.',
    handler(input, ctx) {
      return updateWorkspace(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(UpdateWorkspaceSchema).schema,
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
    inputSchema: EMPTY_OBJECT_INPUT_SCHEMA,
    name: 'list_members',
  },
  {
    annotations: PLAIN_WRITE,
    description:
      'Invite a user to the workspace by email. Admin+ only. Creates the user record if they do not exist yet.',
    handler(input, ctx) {
      return inviteMember(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(InviteMemberSchema).schema,
    name: 'invite_member',
  },
  {
    annotations: DESTRUCTIVE,
    description: 'Remove a member from the workspace. Owner only. Cannot remove yourself.',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { userId } = yield* decodeEffectWith(decodeRemoveMember, input)
        return yield* removeMember(ctx, userId)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(RemoveMemberInput).schema,
    name: 'remove_member',
  },
  {
    annotations: DESTRUCTIVE,
    description: "Change a workspace member's role. Owner only.",
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { userId, role } = yield* decodeEffectWith(decodeUpdateMemberRole, input)
        return yield* updateMemberRole(ctx, userId, { role })
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(UpdateMemberRoleInput).schema,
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
    inputSchema: EMPTY_OBJECT_INPUT_SCHEMA,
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
    inputSchema: Schema.toJsonSchemaDocument(UpdateWorkspaceBrandSchema).schema,
    name: 'update_workspace_brand',
  },
]
