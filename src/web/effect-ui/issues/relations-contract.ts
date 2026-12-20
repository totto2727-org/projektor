import { Schema } from 'effect'
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from 'effect/http-api'

import { ISSUE_REF_PATTERN } from '#contracts/issue-ref.ts'

import { HTTP_SEE_OTHER } from './contract.ts'

export const CREATE_RELATION_PATH = '/issues/relations/create'
export const REMOVE_RELATION_PATH = '/issues/relations/remove'
export const issueRelationsAnchor = 'issue-relations'

export const RelationTarget = Schema.Struct({
  workspaceSlug: Schema.NonEmptyString,
  projectId: Schema.NonEmptyString,
  issueId: Schema.NonEmptyString,
})
export const RelationType = Schema.Literals(['relates_to', 'blocks', 'blocked_by', 'duplicates'])
export type RelationTypeValue = typeof RelationType.Type
export const relationLabel = {
  relates_to: 'Relates to',
  blocks: 'Blocks',
  blocked_by: 'Blocked by',
  duplicates: 'Duplicates',
} satisfies Record<RelationTypeValue, string>

export const MAX_REFERENCE_LENGTH = 64
export const RelationDraft = Schema.Struct({
  ...RelationTarget.fields,
  target: Schema.String.check(Schema.isMaxLength(MAX_REFERENCE_LENGTH)),
  type: Schema.String.check(Schema.isMaxLength(MAX_REFERENCE_LENGTH)),
})
export const RelationValues = Schema.Struct({
  target: Schema.Trim.check(Schema.isPattern(ISSUE_REF_PATTERN)),
  type: RelationType,
})
export const RemoveRelationForm = Schema.Struct({
  ...RelationTarget.fields,
  linkId: Schema.String.check(Schema.isUUID()),
})
const form = HttpApiSchema.asFormUrlEncoded()
const redirect = HttpApiSchema.Empty(HTTP_SEE_OTHER)
const create = HttpApiEndpoint.post('create', CREATE_RELATION_PATH, { payload: form(RelationDraft), success: redirect })
const remove = HttpApiEndpoint.post('remove', REMOVE_RELATION_PATH, {
  payload: form(RemoveRelationForm),
  success: redirect,
})
export const relationWrites = HttpApi.make('ProjektorIssueRelationWrites').add(
  HttpApiGroup.make('relations').add(create, remove),
)
