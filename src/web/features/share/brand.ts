import type { Types } from 'effect'
import { Schema } from 'effect'

import { firstCodePoint, isNonEmptyText } from '#contracts/non-empty-text.ts'

interface LayeredBrand {
  name: string
  mark: string
  accent: string | null
  onAccent: string | null
  logoUrl: string | null
  fontFamily: string | null
  fontUrl: string | null
}

const nullable = Schema.NullOr(Schema.String)
export const WorkspaceBrand = Schema.Struct({
  displayName: nullable,
  accent: nullable,
  onAccent: nullable,
  fontFamily: nullable,
  fontUrl: nullable,
  logoUrl: nullable,
})
export type WorkspaceBrandDto = typeof WorkspaceBrand.Type
export const DeploymentBrand = Schema.Struct({
  name: Schema.String,
  mark: Schema.String,
  accent: nullable,
  onAccent: nullable,
  logoUrl: nullable,
})
export type DeploymentBrandDto = typeof DeploymentBrand.Type
export const DEFAULT_BRAND: DeploymentBrandDto = {
  name: 'Projektor',
  mark: 'P',
  accent: null,
  onAccent: null,
  logoUrl: null,
}

export const layerBrand = function layerBrand(
  base: DeploymentBrandDto,
  workspace: WorkspaceBrandDto,
): Types.Simplify<LayeredBrand> {
  return {
    name: workspace.displayName ?? base.name,
    mark: isNonEmptyText(workspace.displayName)
      ? (firstCodePoint(workspace.displayName.trim())?.toUpperCase() ?? base.mark)
      : base.mark,
    accent: workspace.accent ?? base.accent,
    onAccent: workspace.onAccent ?? base.onAccent,
    logoUrl: workspace.logoUrl ?? base.logoUrl,
    fontFamily: workspace.fontFamily,
    fontUrl: workspace.fontUrl,
  }
}
