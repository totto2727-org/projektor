import { Schema } from 'effect'

import { BrandOverride } from './brand-override.ts'
import { structInOrder } from './ordered-schema.ts'

const WorkspaceBrandCodec = structInOrder([
  ['displayName', BrandOverride],
  ['accent', BrandOverride],
  ['onAccent', BrandOverride],
  ['fontFamily', BrandOverride],
  ['fontUrl', BrandOverride],
  ['logoUrl', BrandOverride],
])

export type WorkspaceBrandOverrides = typeof WorkspaceBrandCodec.Type
export const encodeWorkspaceBrand = Schema.encodeEffect(WorkspaceBrandCodec)
