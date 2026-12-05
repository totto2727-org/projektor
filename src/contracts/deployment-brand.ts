import { Schema } from 'effect'

import { BrandOverride } from './brand-override.ts'
import { firstCodePoint, trimNonEmptyText } from './non-empty-text.ts'
import { fieldsInOrder } from './ordered-fields.ts'

export const DeploymentBrand = Schema.Struct(
  fieldsInOrder([
    ['name', Schema.String],
    ['mark', Schema.String],
    ['accent', BrandOverride],
    ['onAccent', BrandOverride],
    ['logoUrl', BrandOverride],
  ]),
)

export type BrandConfig = Schema.Schema.Type<typeof DeploymentBrand>

export const defaultBrand: BrandConfig = fieldsInOrder([
  ['name', 'Projektor'],
  ['mark', 'P'],
  ['accent', undefined],
  ['onAccent', undefined],
  ['logoUrl', undefined],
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
    ['accent', trimNonEmptyText(env.BRAND_ACCENT)],
    ['onAccent', trimNonEmptyText(env.BRAND_ON_ACCENT)],
    ['logoUrl', trimNonEmptyText(env.BRAND_LOGO_URL)],
  ])
}
