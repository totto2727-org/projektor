import { Effect, Option, Schema, String } from 'effect'
import { HttpServerRequest } from 'effect/http'
import { HtmlServer } from 'effect/ui/html'

import { HTTP_BAD_REQUEST } from '#contracts/http-status.ts'
import { SettingsGroupsSchema } from '#contracts/web-schemas/settings.ts'
import { browserRequest, coreResult } from '@/core.ts'
import { groupCommands } from '@/features/settings/data.ts'
import {
  CreateGroupInputSchema,
  GroupDescriptionInputSchema,
  GroupGrantInputSchema,
  GroupMemberInputSchema,
  GroupProjectIdentitySchema,
  GroupViewSchema,
  RenameGroupInputSchema,
} from '@/features/settings/input-schemas.ts'
import { RequestServices } from '@/request.ts'
import type { PageFailure } from '@/request.ts'
import { runBrowserCommand } from '@/server/browser-command.ts'
import type { BrowserCommandClient } from '@/server/browser-command.ts'
import { ScopeError } from '@/server/errors.ts'
import { resolveWorkspaceFunctionContext } from '@/server/function-context.ts'

import { mutationRequest } from './form-request.ts'
import { DeleteGroupForm, GROUPS_PATH, groupsUrl } from './groups-contract.ts'
import { MembersPage, canManageGroups } from './groups-members.ts'
import { GroupsPage } from './groups-page.ts'
import { PickWorkspace } from './page.ts'
import type { Document, SettingsEffect } from './response.ts'
import { afterMutation, renderOptions, renderPage } from './response.ts'

const isGroupView = Schema.is(GroupViewSchema)

export const listGroups = (document: Document): SettingsEffect<RequestServices> =>
  Effect.gen(function* () {
    const services = yield* RequestServices
    const scope = yield* services.scope({ requireWorkspace: true, projectHint: '' })
    const { selection } = scope
    if (selection.kind !== 'workspace') {
      const page = yield* HtmlServer.renderToHtml(
        PickWorkspace,
        {
          path: GROUPS_PATH,
          title: 'Groups',
          workspaces: scope.workspaces,
        },
        renderOptions,
      )
      return renderPage(document, page)
    }
    const { workspace } = selection
    const view = services.url.searchParams.get('view') ?? 'groups'
    if (!isGroupView(view)) {
      return yield* new ScopeError(HTTP_BAD_REQUEST, 'Invalid groups view.')
    }
    const proof = browserRequest(services.request)
    const data = yield* coreResult(SettingsGroupsSchema, services.core.webSettingsGroups(proof, workspace.id))
    const admin = canManageGroups(data.role)
    const membersView = view === 'members' && admin
    const render = membersView
      ? HtmlServer.renderToHtml(MembersPage, { data, workspace }, renderOptions)
      : HtmlServer.renderToHtml(GroupsPage, { data, workspace }, renderOptions)
    const page = yield* render
    return renderPage(document, page, { kind: admin && !membersView ? 'form' : 'read-only' })
  })

const createForm = HttpServerRequest.schemaBodyUrlParams(CreateGroupInputSchema)
const renameForm = HttpServerRequest.schemaBodyUrlParams(RenameGroupInputSchema)
const descriptionForm = HttpServerRequest.schemaBodyUrlParams(GroupDescriptionInputSchema)
const deleteForm = HttpServerRequest.schemaBodyUrlParams(DeleteGroupForm)

const memberForm = HttpServerRequest.schemaBodyUrlParams(GroupMemberInputSchema)
const grantForm = HttpServerRequest.schemaBodyUrlParams(GroupGrantInputSchema)
const removeGrantForm = HttpServerRequest.schemaBodyUrlParams(GroupProjectIdentitySchema)

const groupMutation = <Input extends { workspaceSlug: string }, A>(
  readForm: Effect.Effect<Input, unknown, HttpServerRequest.HttpServerRequest>,
  operation: (client: BrowserCommandClient, input: Input) => Effect.Effect<A, PageFailure>,
): SettingsEffect<RequestServices | HttpServerRequest.HttpServerRequest> =>
  Effect.gen(function* () {
    yield* mutationRequest
    const input = yield* readForm.pipe(
      Effect.mapError(() => new ScopeError(HTTP_BAD_REQUEST, 'Check the group form fields and try again.')),
    )
    const context = yield* resolveWorkspaceFunctionContext(input)
    yield* runBrowserCommand(context, (client) => operation(client, input))
    return afterMutation(groupsUrl(context.workspaceSlug))
  })

export const createGroup = groupMutation(createForm, (client, { name }) =>
  groupCommands.createGroup(client, { name: name.trim() }),
)
export const renameGroup = groupMutation(renameForm, (client, { groupId, name }) =>
  groupCommands.updateGroup(client, groupId, { name: name.trim() }),
)
const nonEmpty = Option.liftPredicate(String.isNonEmpty)
export const describeGroup = groupMutation(descriptionForm, (client, { groupId, description }) => {
  const summary = nonEmpty(description.trim())
  return groupCommands.updateGroup(client, groupId, { description: Option.getOrNull(summary) })
})
export const deleteGroup = groupMutation(deleteForm, (client, { groupId }) =>
  groupCommands.deleteGroup(client, groupId),
)

export const addMember = groupMutation(memberForm, (client, { groupId, userId }) =>
  groupCommands.addGroupMember(client, groupId, { userId }),
)
export const removeMember = groupMutation(memberForm, (client, { groupId, userId }) =>
  groupCommands.removeGroupMember(client, groupId, userId),
)
export const setGrant = groupMutation(grantForm, (client, { groupId, projectId, role }) =>
  groupCommands.setGroupGrant(client, groupId, { projectId, role }),
)
export const removeGrant = groupMutation(removeGrantForm, (client, { groupId, projectId }) =>
  groupCommands.removeGroupGrant(client, groupId, projectId),
)
