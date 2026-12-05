import { Predicate } from 'effect'
import { z } from 'zod'

import { objectInOrder } from './common.ts'

const MAX_DISPLAY_NAME_LENGTH = 100
const MAX_FONT_FAMILY_LENGTH = 100

export const WORKSPACE_BRAND_FIELDS = ['displayName', 'accent', 'onAccent', 'fontFamily', 'fontUrl'] as const

const HexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/u)

export const UpdateWorkspaceBrandSchema = objectInOrder([
  ['displayName', z.string().nonempty().max(MAX_DISPLAY_NAME_LENGTH).optional()],
  ['accent', HexColor.optional()],
  ['onAccent', HexColor.optional()],
  ['fontFamily', z.string().nonempty().max(MAX_FONT_FAMILY_LENGTH).optional()],
  [
    'fontUrl',
    z
      .string()
      .check(z.url())
      .refine((fontUrl) => fontUrl.startsWith('https://'), 'fontUrl must be an https:// URL')
      .optional(),
  ],
  ['clear', z.array(z.enum(WORKSPACE_BRAND_FIELDS)).nonempty().max(WORKSPACE_BRAND_FIELDS.length).optional()],
])
  .strict()
  .refine(({ clear, ...values }) => clear?.some((field) => Predicate.isNotNullish(values[field])) !== true, {
    message: 'A brand override cannot be set and cleared in the same update',
    path: ['clear'],
  })
