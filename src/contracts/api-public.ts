import { Schema } from 'effect'

import { structInOrder } from './ordered-schema.ts'
import { WorkspaceBrandOverridesSchema } from './workspace-brand.ts'

const StringSchema = Schema.String
const OptionalSharedText = Schema.optionalKey(StringSchema)
export const ApiConsentWorkspace = Schema.Option(
  structInOrder([
    ['id', StringSchema],
    ['name', StringSchema],
    ['slug', StringSchema],
    ['role', StringSchema],
  ]),
)
export const ApiSubmittedFeedback = structInOrder([
  ['id', StringSchema],
  ['corsAllowOrigin', Schema.optionalKey(StringSchema)],
])
export const ApiSharedIssue = structInOrder([
  ['title', StringSchema],
  ['body', OptionalSharedText],
  ['priority', StringSchema],
  ['status_name', OptionalSharedText],
  ['status_category', OptionalSharedText],
  ['project_key', OptionalSharedText],
  ['project_name', OptionalSharedText],
  ['assignee_name', OptionalSharedText],
  ['created_at', Schema.Number],
  ['expires_at', Schema.Number],
  [
    'customFields',
    Schema.Array(Schema.Struct({ key: StringSchema, label: StringSchema, type: StringSchema, value: StringSchema })),
  ],
  ['brand', WorkspaceBrandOverridesSchema],
])
export const ApiRealtimeSnapshot = structInOrder([
  ['userId', StringSchema],
  ['workspaceId', StringSchema],
  ['role', Schema.Literals(['owner', 'admin', 'member', 'viewer'])],
  ['visibleProjectIds', Schema.Array(StringSchema)],
])
