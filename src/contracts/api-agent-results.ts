import { Schema } from 'effect'

import { ApiPrincipal, ApiUserBootstrap, ApiWorkspace } from './api-auth.ts'
import { BooleanSchema, Id, Named, NumberSchema, Ok, StringSchema, array } from './api-result-codecs.ts'
import { extendStructInOrder, structInOrder } from './ordered-schema.ts'
import { ReviewStatusSchema } from './review-targets.ts'

const SessionFields = {
  id: StringSchema,
  workspaceId: StringSchema,
  issueId: Schema.optionalKey(StringSchema),
  tokenId: Schema.optionalKey(StringSchema),
  name: StringSchema,
  status: Schema.Literals(['active', 'ended']),
  startedAt: NumberSchema,
  lastHeartbeatAt: NumberSchema,
  endedAt: Schema.optionalKey(NumberSchema),
}

const Session = Schema.Struct(SessionFields)
const ActiveSession = Schema.Struct({
  ...SessionFields,
  issueRef: Schema.optionalKey(StringSchema),
  live: BooleanSchema,
})

const Lease = structInOrder([
  ['id', StringSchema],
  ['workspaceId', StringSchema],
  ['issueId', StringSchema],
  ['agentSessionId', StringSchema],
  ['claimedAt', NumberSchema],
  ['releasedAt', Schema.optionalKey(NumberSchema)],
  ['releaseReason', Schema.optionalKey(StringSchema)],
])

const ClaimFields = {
  id: StringSchema,
  workspaceId: StringSchema,
  issueId: StringSchema,
  agentId: Schema.optionalKey(StringSchema),
  path: StringSchema,
  claimedAt: NumberSchema,
}

const Claim = Schema.Struct(ClaimFields)

const Message = structInOrder([
  ['id', StringSchema],
  ['workspaceId', StringSchema],
  ['scope', StringSchema],
  ['agentId', Schema.optionalKey(StringSchema)],
  ['body', StringSchema],
  ['createdAt', NumberSchema],
])

const ReleasedClaimFields = { ...ClaimFields, releasedAt: NumberSchema, releaseReason: StringSchema }
const ReleasedClaim = Schema.Struct(ReleasedClaimFields)

const DisplacedClaim = Schema.Struct({ ...ReleasedClaimFields, live: BooleanSchema })

const Claims = Schema.Struct({
  created: array(Claim),
  overridden: array(DisplacedClaim),
  reclaimed: array(DisplacedClaim),
})

const Comment = structInOrder([
  ['id', StringSchema],
  ['body', StringSchema],
  ['created_at', NumberSchema],
  ['updated_at', NumberSchema],
  ['author_id', StringSchema],
  ['author_name', StringSchema],
  ['author_email', StringSchema],
])

const Attachment = structInOrder([
  ['id', StringSchema],
  ['kind', Schema.Literals(['file', 'wiki_ref', 'url'])],
  ['filename', StringSchema],
  ['contentType', StringSchema],
  ['size', NumberSchema],
  ['url', Schema.optionalKey(StringSchema)],
  ['createdAt', NumberSchema],
  ['reviewStatus', Schema.optionalKey(ReviewStatusSchema)],
  ['wikiPage', Schema.optionalKey(Schema.Struct({ id: StringSchema, title: StringSchema, url: StringSchema }))],
])

const CustomField = structInOrder([
  ['id', StringSchema],
  ['workspaceId', StringSchema],
  ['projectId', Schema.optionalKey(StringSchema)],
  ['key', StringSchema],
  ['label', StringSchema],
  ['type', Schema.Literals(['text', 'number', 'select', 'date', 'user'])],
  ['options', Schema.optionalKey(array(StringSchema))],
  ['createdAt', NumberSchema],
  ['isInternal', BooleanSchema],
])

const GroupFields = {
  id: StringSchema,
  name: StringSchema,
  description: Schema.optionalKey(StringSchema),
  createdAt: NumberSchema,
}

const Group = extendStructInOrder(GroupFields, [
  ['memberCount', NumberSchema],
  ['grantCount', NumberSchema],
])

const GroupGrantRole = Schema.Literals(['viewer', 'member', 'admin'])

const GroupDetail = extendStructInOrder(GroupFields, [
  ['workspaceId', StringSchema],
  [
    'members',
    array(
      structInOrder([
        ['userId', StringSchema],
        ['email', StringSchema],
        ['name', StringSchema],
        ['addedAt', NumberSchema],
        ['addedBy', StringSchema],
      ]),
    ),
  ],
  [
    'grants',
    array(
      structInOrder([
        ['projectId', StringSchema],
        ['projectName', StringSchema],
        ['projectKey', StringSchema],
        ['role', GroupGrantRole],
      ]),
    ),
  ],
])

export const agentResults = [
  ['apiAuthenticate', ApiPrincipal],
  ['apiResolveWorkspace', ApiWorkspace],
  [
    'apiListWorkspaces',
    array(
      structInOrder([
        ['id', StringSchema],
        ['name', StringSchema],
        ['slug', StringSchema],
        ['role', StringSchema],
        ['createdAt', NumberSchema],
      ]),
    ),
  ],
  ['apiUserBootstrap', ApiUserBootstrap],
  ['apiCreateWorkspace', Schema.Struct({ id: StringSchema, name: StringSchema, slug: StringSchema })],
  ['apiCreateUserToken', Schema.Struct({ token: StringSchema })],
  ['apiDeleteUserToken', Ok],
  ['apiRegisterAgent', Session],
  [
    'apiStartWork',
    structInOrder([
      ['sessionId', StringSchema],
      ['lease', Lease],
      ['claimedFiles', array(Claim)],
    ]),
  ],
  ['apiHeartbeatAgent', Session],
  ['apiEndAgent', Session],
  ['apiFinishWork', Session],
  [
    'apiListActiveAgents',
    Schema.Struct({
      items: array(ActiveSession),
    }),
  ],
  ['apiPostMessage', Message],
  ['apiListMessages', Schema.Struct({ items: array(Message), nextCursor: Schema.optionalKey(StringSchema) })],
  ['apiClaimFiles', Claims],
  [
    'apiReleaseFiles',
    structInOrder([
      ['released', array(ReleasedClaim)],
      ['count', NumberSchema],
    ]),
  ],
  [
    'apiListFileClaims',
    Schema.Struct({
      items: array(
        extendStructInOrder(ClaimFields, [
          ['issueRef', StringSchema],
          ['live', BooleanSchema],
        ]),
      ),
    }),
  ],
  ['apiClaimIssue', Lease],
  ['apiReleaseIssue', Ok],
  [
    'apiListIssueLeases',
    Schema.Struct({
      items: array(
        structInOrder([
          ['id', StringSchema],
          ['issueId', StringSchema],
          ['issueRef', StringSchema],
          ['agentSessionId', StringSchema],
          ['agentName', StringSchema],
          ['claimedAt', NumberSchema],
          ['live', BooleanSchema],
        ]),
      ),
    }),
  ],
  ['apiListComments', array(Comment)],
  ['apiAddComment', Id],
  ['apiUpdateComment', Ok],
  ['apiDeleteComment', Ok],
  ['apiListAttachments', array(Attachment)],
  ['apiCreateLinkAttachment', Schema.Struct({ id: StringSchema, kind: Schema.Literals(['wiki_ref', 'url']) })],
  ['apiGetAttachment', Attachment],
  ['apiDeleteAttachment', Schema.Struct({ r2Key: StringSchema })],
  ['apiSetAttachmentReviewStatus', Ok],
  ['apiListCustomFieldDefs', array(CustomField)],
  [
    'apiCreateCustomFieldDef',
    Schema.Struct({
      id: StringSchema,
      key: StringSchema,
      label: StringSchema,
      type: StringSchema,
    }),
  ],
  ['apiUpdateCustomFieldDef', Ok],
  ['apiDeleteCustomFieldDef', Ok],
  ['apiListGroups', array(Group)],
  ['apiGetGroup', GroupDetail],
  [
    'apiListMemberGroups',
    array(
      structInOrder([
        ['userId', StringSchema],
        ['groups', array(Named)],
      ]),
    ),
  ],
  [
    'apiCreateGroup',
    structInOrder([
      ['id', StringSchema],
      ['name', StringSchema],
      ['description', Schema.optionalKey(StringSchema)],
    ]),
  ],
  ['apiUpdateGroup', Ok],
  ['apiDeleteGroup', Ok],
  ['apiAddGroupMember', Ok],
  ['apiRemoveGroupMember', Ok],
  ['apiSetGroupGrant', Ok],
  ['apiRemoveGroupGrant', Ok],
] as const
