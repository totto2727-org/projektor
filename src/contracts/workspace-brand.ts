import { Schema } from 'effect'

import { structInOrder } from './ordered-schema.ts'

const optionalText = Schema.optionalKey(Schema.String)

export const WorkspaceBrandOverridesSchema = structInOrder([
  ['displayName', optionalText],
  ['accent', optionalText],
  ['onAccent', optionalText],
  ['fontFamily', optionalText],
  ['fontUrl', optionalText],
  ['logoUrl', optionalText],
])

export type WorkspaceBrandOverrides = typeof WorkspaceBrandOverridesSchema.Type
