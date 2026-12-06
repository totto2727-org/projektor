import { Schema, Struct } from 'effect'

import { WorkspaceBrandOverridesSchema } from './workspace-brand.ts'

export const WorkspaceBrand = Schema.Struct(
  Struct.omit(WorkspaceBrandOverridesSchema.fields, ['fontFamily', 'fontUrl']),
)
