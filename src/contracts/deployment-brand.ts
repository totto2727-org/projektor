import { Schema } from 'effect'

import { JSON_NULL } from './json-null.ts'
import { firstCodePoint, trimNonEmptyText } from './non-empty-text.ts'
import { fieldsInOrder } from './ordered-fields.ts'

const DeploymentBrand = Schema.Struct(
  fieldsInOrder([
    ['name', Schema.String],
    ['mark', Schema.String],
    ['accent', Schema.NullOr(Schema.String)],
    ['onAccent', Schema.NullOr(Schema.String)],
    ['logoUrl', Schema.NullOr(Schema.String)],
  ]),
)

export type BrandConfig = Schema.Schema.Type<typeof DeploymentBrand>

export const defaultBrand: BrandConfig = fieldsInOrder([
  ['name', 'Projektor'],
  ['mark', 'P'],
  ['accent', JSON_NULL],
  ['onAccent', JSON_NULL],
  ['logoUrl', JSON_NULL],
])

interface BrandEnvironment {
  BRAND_NAME?: string
  BRAND_MARK?: string
  BRAND_ACCENT?: string
  BRAND_ON_ACCENT?: string
  BRAND_LOGO_URL?: string
}

export const deriveBrandMark = function deriveBrandMark(name: string): string {
  return firstCodePoint(name.trim())?.toUpperCase() ?? 'P'
}

export const deploymentBrand = function deploymentBrand(env: BrandEnvironment): BrandConfig {
  const name = trimNonEmptyText(env.BRAND_NAME) ?? defaultBrand.name
  return fieldsInOrder([
    ['name', name],
    ['mark', firstCodePoint(env.BRAND_MARK?.trim() ?? '') ?? deriveBrandMark(name)],
    ['accent', trimNonEmptyText(env.BRAND_ACCENT) ?? JSON_NULL],
    ['onAccent', trimNonEmptyText(env.BRAND_ON_ACCENT) ?? JSON_NULL],
    ['logoUrl', trimNonEmptyText(env.BRAND_LOGO_URL) ?? JSON_NULL],
  ])
}
