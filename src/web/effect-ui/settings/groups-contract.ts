import { Schema } from 'effect'
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from 'effect/http-api'

import {
  CreateGroupInputSchema,
  GroupDescriptionInputSchema,
  GroupGrantInputSchema,
  GroupIdentitySchema,
  GroupMemberInputSchema,
  GroupProjectIdentitySchema,
  RenameGroupInputSchema,
} from '@/features/settings/input-schemas.ts'
import type { GroupView } from '@/features/settings/input-schemas.ts'

export const GROUPS_PATH = '/settings/groups'
export const CREATE_GROUP_PATH = `${GROUPS_PATH}/create`
export const RENAME_GROUP_PATH = `${GROUPS_PATH}/rename`
export const DESCRIBE_GROUP_PATH = `${GROUPS_PATH}/describe`
export const DELETE_GROUP_PATH = `${GROUPS_PATH}/delete`
export const ADD_MEMBER_PATH = `${GROUPS_PATH}/member/add`
export const REMOVE_MEMBER_PATH = `${GROUPS_PATH}/member/remove`
export const SET_GRANT_PATH = `${GROUPS_PATH}/grant/set`
export const REMOVE_GRANT_PATH = `${GROUPS_PATH}/grant/remove`
export const groupsUrl = (workspaceSlug: string, view: GroupView = 'groups'): string => {
  const query = new URLSearchParams({ workspace: workspaceSlug, ...(view === 'members' ? { view } : undefined) })
  return `${GROUPS_PATH}?${query}`
}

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
const memberForm = form(GroupMemberInputSchema)
const grantForm = form(GroupGrantInputSchema)
const removeGrantForm = form(GroupProjectIdentitySchema)

export const groupApi = HttpApiGroup.make('groups').add(
  HttpApiEndpoint.get('listGroups', GROUPS_PATH, { success: html }),
  HttpApiEndpoint.post('createGroup', CREATE_GROUP_PATH, { payload: createForm, success: seeOther }),
  HttpApiEndpoint.post('renameGroup', RENAME_GROUP_PATH, { payload: renameForm, success: seeOther }),
  HttpApiEndpoint.post('describeGroup', DESCRIBE_GROUP_PATH, { payload: describeForm, success: seeOther }),
  HttpApiEndpoint.post('deleteGroup', DELETE_GROUP_PATH, { payload: deleteForm, success: seeOther }),
  HttpApiEndpoint.post('addMember', ADD_MEMBER_PATH, { payload: memberForm, success: seeOther }),
  HttpApiEndpoint.post('removeMember', REMOVE_MEMBER_PATH, { payload: memberForm, success: seeOther }),
  HttpApiEndpoint.post('setGrant', SET_GRANT_PATH, { payload: grantForm, success: seeOther }),
  HttpApiEndpoint.post('removeGrant', REMOVE_GRANT_PATH, { payload: removeGrantForm, success: seeOther }),
)
