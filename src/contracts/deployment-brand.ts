import { Schema } from 'effect'

import { firstCodePoint, trimNonEmptyText } from './non-empty-text.ts'
import { fieldsInOrder } from './ordered-fields.ts'

export const DeploymentBrand = Schema.Struct(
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
  // oxlint-disable-next-line unicorn/no-null -- The serialized brand includes this nullable property when no override is configured.
  ['accent', null],
  // oxlint-disable-next-line unicorn/no-null -- The serialized brand includes this nullable property when no override is configured.
  ['onAccent', null],
  // oxlint-disable-next-line unicorn/no-null -- The serialized brand includes this nullable property when no override is configured.
  ['logoUrl', null],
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
    // oxlint-disable-next-line unicorn/no-null -- The serialized brand includes this nullable property when no override is configured.
    ['accent', trimNonEmptyText(env.BRAND_ACCENT) ?? null],
    // oxlint-disable-next-line unicorn/no-null -- The serialized brand includes this nullable property when no override is configured.
    ['onAccent', trimNonEmptyText(env.BRAND_ON_ACCENT) ?? null],
    // oxlint-disable-next-line unicorn/no-null -- The serialized brand includes this nullable property when no override is configured.
    ['logoUrl', trimNonEmptyText(env.BRAND_LOGO_URL) ?? null],
  ])
}
