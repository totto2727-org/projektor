import { Schema } from 'effect'
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from 'effect/http-api'

import {
  CreateGroupInputSchema,
  GroupDescriptionInputSchema,
  GroupIdentitySchema,
  RenameGroupInputSchema,
} from '@/features/settings/input-schemas.ts'

export const GROUPS_PATH = '/settings/groups'
export const CREATE_GROUP_PATH = `${GROUPS_PATH}/create`
export const RENAME_GROUP_PATH = `${GROUPS_PATH}/rename`
export const DESCRIBE_GROUP_PATH = `${GROUPS_PATH}/describe`
export const DELETE_GROUP_PATH = `${GROUPS_PATH}/delete`
export const groupsUrl = (workspaceSlug: string): string =>
  `${GROUPS_PATH}?${new URLSearchParams({ workspace: workspaceSlug })}`

export const DeleteGroupForm = GroupIdentitySchema.mapFields((fields) => ({
  ...fields,
  confirm: Schema.Literal('delete'),
}))

const html = Schema.String.pipe(HttpApiSchema.asText({ contentType: 'text/html' }))
const form = HttpApiSchema.asFormUrlEncoded()
const seeOther = Schema.Void.pipe(HttpApiSchema.status('SeeOther'))
const createForm = form(CreateGroupInputSchema)
const renameForm = form(RenameGroupInputSchema)
const describeForm = form(GroupDescriptionInputSchema)
const deleteForm = form(DeleteGroupForm)

export const groupApi = HttpApiGroup.make('groups').add(
  HttpApiEndpoint.get('listGroups', GROUPS_PATH, { success: html }),
  HttpApiEndpoint.post('createGroup', CREATE_GROUP_PATH, { payload: createForm, success: seeOther }),
  HttpApiEndpoint.post('renameGroup', RENAME_GROUP_PATH, { payload: renameForm, success: seeOther }),
  HttpApiEndpoint.post('describeGroup', DESCRIBE_GROUP_PATH, { payload: describeForm, success: seeOther }),
  HttpApiEndpoint.post('deleteGroup', DELETE_GROUP_PATH, { payload: deleteForm, success: seeOther }),
)
