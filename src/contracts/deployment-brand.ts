import { Predicate, Schema } from 'effect'

import { firstCodePoint, trimNonEmptyText } from './non-empty-text.ts'
import { structInOrder } from './ordered-schema.ts'

export const DeploymentBrand = structInOrder([
  ['name', Schema.String],
  ['mark', Schema.String],
  ['accent', Schema.optionalKey(Schema.String)],
  ['onAccent', Schema.optionalKey(Schema.String)],
  ['logoUrl', Schema.optionalKey(Schema.String)],
])

export type BrandConfig = Schema.Schema.Type<typeof DeploymentBrand>

export const defaultBrand: BrandConfig = { name: 'Projektor', mark: 'P' }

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

export const deploymentBrand = function deploymentBrand(env?: BrandEnvironment): BrandConfig {
  const name = trimNonEmptyText(env?.BRAND_NAME) ?? defaultBrand.name
  const accent = trimNonEmptyText(env?.BRAND_ACCENT)
  const onAccent = trimNonEmptyText(env?.BRAND_ON_ACCENT)
  const logoUrl = trimNonEmptyText(env?.BRAND_LOGO_URL)
  return {
    name,
    mark: firstCodePoint(env?.BRAND_MARK?.trim() ?? '') ?? deriveBrandMark(name),
    ...(Predicate.isNullish(accent) ? undefined : { accent }),
    ...(Predicate.isNullish(onAccent) ? undefined : { onAccent }),
    ...(Predicate.isNullish(logoUrl) ? undefined : { logoUrl }),
  }
}
