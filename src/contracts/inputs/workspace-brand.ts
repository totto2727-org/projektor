import { Predicate, Schema } from 'effect'

import { fieldIssue, structInOrder } from './common.ts'

const MAX_DISPLAY_NAME_LENGTH = 100
const MAX_FONT_FAMILY_LENGTH = 100

export const WORKSPACE_BRAND_FIELDS = ['displayName', 'accent', 'onAccent', 'fontFamily', 'fontUrl'] as const

const HexColor = Schema.String.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/u))

const DisplayName = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_DISPLAY_NAME_LENGTH))
const FontFamily = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_FONT_FAMILY_LENGTH))

const isHttpsUrl = function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

const FontUrl = Schema.String.check(
  Schema.makeFilter((value) => (isHttpsUrl(value) ? undefined : 'fontUrl must be an https:// URL')),
)

const ClearBrandFields = Schema.NonEmptyArray(Schema.Literals(WORKSPACE_BRAND_FIELDS)).check(
  Schema.isMaxLength(WORKSPACE_BRAND_FIELDS.length),
)

const UpdateWorkspaceBrandBase = structInOrder([
  ['displayName', Schema.optionalKey(DisplayName)],
  ['accent', Schema.optionalKey(HexColor)],
  ['onAccent', Schema.optionalKey(HexColor)],
  ['fontFamily', Schema.optionalKey(FontFamily)],
  ['fontUrl', Schema.optionalKey(FontUrl)],
  ['clear', Schema.optionalKey(ClearBrandFields)],
])

export const UpdateWorkspaceBrandSchema = UpdateWorkspaceBrandBase.check(
  Schema.makeFilter(({ clear, ...values }) =>
    clear?.some((field) => Predicate.isNotNullish(values[field])) === true
      ? fieldIssue('clear', 'A brand override cannot be set and cleared in the same update')
      : undefined,
  ),
)
