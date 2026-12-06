import { Schema } from 'effect'

import { structInOrder } from '#contracts/ordered-schema.ts'
import { WorkspaceBrandOverridesSchema } from '#contracts/workspace-brand.ts'

const OptionalSharedText = Schema.optionalKey(Schema.String)
export const SharedIssue = structInOrder([
  ['title', Schema.String],
  ['body', OptionalSharedText],
  ['priority', Schema.String],
  ['status_name', OptionalSharedText],
  ['status_category', OptionalSharedText],
  ['project_key', OptionalSharedText],
  ['project_name', OptionalSharedText],
  ['assignee_name', OptionalSharedText],
  ['created_at', Schema.Number],
  ['expires_at', Schema.Number],
  [
    'customFields',
    Schema.Array(
      Schema.Struct({ key: Schema.String, label: Schema.String, type: Schema.String, value: Schema.String }),
    ),
  ],
  ['brand', WorkspaceBrandOverridesSchema],
])
