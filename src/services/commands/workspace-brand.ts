import { Effect, Iterable, Predicate, Schema, Struct } from 'effect'
import { SecureRandom } from 'effect/crypto'

import { MAX_LOGO_SIZE } from '#contracts/file-limits.ts'
import { decodeStrictEffectWith } from '#contracts/inputs/common.ts'
import { UpdateWorkspaceBrandSchema, WORKSPACE_BRAND_FIELDS } from '#contracts/inputs/workspace-brand.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import type { WorkspaceBrandOverrides } from '#contracts/workspace-brand.ts'
import type { WorkspaceBrand } from '#db'
import { d1Queries } from '#db/reylo.ts'
import * as data from '#services'

import { ForbiddenError, NotFoundError, PayloadTooLargeError, UnsupportedMediaTypeError } from './errors.ts'
import updateWorkspaceBrandQuery from './sql/update-workspace-brand.sql'
import type { ServiceCtx } from './types.ts'

const decodeUpdateWorkspaceBrand = Schema.decodeUnknownResult(UpdateWorkspaceBrandSchema, { onExcessProperty: 'error' })

const requireStoredBrand = (
  db: D1Database,
  workspaceId: string,
): Effect.Effect<WorkspaceBrand, data.DataQueryError | NotFoundError> =>
  data
    .readWorkspaceBrand(db, workspaceId)
    .pipe(Effect.filterOrFail(Predicate.isNotNullish, () => new NotFoundError('Workspace not found')))

const requireBrandWrite = function requireBrandWrite(ctx: ServiceCtx): Effect.Effect<void, ForbiddenError> {
  return ctx.role !== 'owner' && ctx.role !== 'admin' ? Effect.fail(new ForbiddenError()) : Effect.void
}

const writeBrand = (ctx: ServiceCtx, brand: WorkspaceBrand): Effect.Effect<unknown, data.DataQueryError> =>
  d1Queries(ctx.db).run('updateWorkspaceBrand', updateWorkspaceBrandQuery, {
    brand: JSON.stringify(brand),
    workspaceId: ctx.workspaceId,
  })

const brandOverrides = function brandOverrides(brand: WorkspaceBrand, workspaceSlug: string): WorkspaceBrandOverrides {
  const { displayName, accent, onAccent, fontFamily, fontUrl, logoR2Key } = brand
  return {
    ...(Predicate.isNullish(displayName) ? undefined : { displayName }),
    ...(Predicate.isNullish(accent) ? undefined : { accent }),
    ...(Predicate.isNullish(onAccent) ? undefined : { onAccent }),
    ...(Predicate.isNullish(fontFamily) ? undefined : { fontFamily }),
    ...(Predicate.isNullish(fontUrl) ? undefined : { fontUrl }),
    ...(Predicate.isTruthy(logoR2Key) ? { logoUrl: `/api/workspaces/${workspaceSlug}/brand/logo` } : undefined),
  }
}

export const getWorkspaceBrand = Effect.fn('getWorkspaceBrand')(function* (
  ctx: Pick<ServiceCtx, 'db' | 'workspaceId'>,
  workspaceSlug: string,
) {
  return brandOverrides(yield* requireStoredBrand(ctx.db, ctx.workspaceId), workspaceSlug)
})

export const getWorkspaceBrandForShare = Effect.fn('getWorkspaceBrandForShare')(function* (
  db: D1Database,
  workspaceId: string,
  workspaceSlug: string,
): Effect.fn.Return<WorkspaceBrandOverrides, data.DataQueryError | NotFoundError> {
  return brandOverrides(yield* requireStoredBrand(db, workspaceId), workspaceSlug)
})

export const getWorkspaceBrandLogoR2Key = Effect.fn('getWorkspaceBrandLogoR2Key')(function* (
  db: D1Database,
  workspaceId: string,
): Effect.fn.Return<string | undefined, data.DataQueryError> {
  const workspaceBrand = yield* data.readWorkspaceBrand(db, workspaceId)
  return workspaceBrand?.logoR2Key ?? undefined
})

export const updateWorkspaceBrand = Effect.fn('updateWorkspaceBrand')(function* (
  ctx: ServiceCtx,
  workspaceSlug: string,
  input: unknown,
): Effect.fn.Return<WorkspaceBrandOverrides, unknown> {
  yield* requireBrandWrite(ctx)
  const parsed = yield* decodeStrictEffectWith(decodeUpdateWorkspaceBrand, input)

  const current = yield* requireStoredBrand(ctx.db, ctx.workspaceId)
  const { clear = [], ...updates } = parsed
  const next: WorkspaceBrand = Struct.omit(current, [...clear])
  Iterable.forEach(WORKSPACE_BRAND_FIELDS, (key) => {
    const value = updates[key]
    if (Predicate.isNotNullish(value)) {
      next[key] = value
    }
  })

  yield* writeBrand(ctx, next)
  return brandOverrides(next, workspaceSlug)
}, Effect.uninterruptible)

const ALLOWED_LOGO_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])

export const uploadWorkspaceLogo = Effect.fn('uploadWorkspaceLogo')(function* (
  ctx: ServiceCtx,
  file: Readonly<{ size: number; type: string; arrayBuffer: () => Promise<ArrayBuffer> }>,
): Effect.fn.Return<{ ok: true }, unknown, SecureRandom.SecureRandom> {
  yield* requireBrandWrite(ctx)
  if (file.size > MAX_LOGO_SIZE) {
    return yield* Effect.fail(new PayloadTooLargeError('Logo too large (max 2 MB)'))
  }
  const contentType = file.type || ''
  if (!ALLOWED_LOGO_TYPES.has(contentType)) {
    return yield* Effect.fail(new UnsupportedMediaTypeError('Logo must be PNG, JPEG or WebP'))
  }

  const current = yield* requireStoredBrand(ctx.db, ctx.workspaceId)
  const r2Key = `${ctx.workspaceId}/brand-logo/${yield* SecureRandom.SecureRandom.use((service) => service.uuidV4())}`
  yield* Effect.promise(async () => {
    await ctx.r2.put(r2Key, await file.arrayBuffer(), { httpMetadata: { contentType } })
  })
  yield* writeBrand(ctx, { ...current, logoR2Key: r2Key }).pipe(
    Effect.tapError(() => Effect.promise(async () => ctx.r2.delete(r2Key))),
  )
  const logoKey = current.logoR2Key
  if (isNonEmptyText(logoKey)) {
    yield* Effect.promise(async () => {
      try {
        await ctx.r2.delete(logoKey)
      } catch {
        // The new logo is already active. Keep it if removing the old object fails.
      }
    })
  }
  return { ok: true }
}, Effect.uninterruptible)

export const deleteWorkspaceLogo = Effect.fn('deleteWorkspaceLogo')(function* (
  ctx: ServiceCtx,
): Effect.fn.Return<{ ok: true }, unknown> {
  yield* requireBrandWrite(ctx)
  const current = yield* requireStoredBrand(ctx.db, ctx.workspaceId)
  const logoKey = current.logoR2Key
  if (isNonEmptyText(logoKey)) {
    const next = { ...current }
    delete next.logoR2Key
    yield* writeBrand(ctx, next)
    yield* Effect.promise(async () => ctx.r2.delete(logoKey))
  }
  return { ok: true }
}, Effect.uninterruptible)

const ownsLogoKey = function ownsLogoKey(workspaceId: string, r2Key: string): boolean {
  return r2Key.startsWith(`${workspaceId}/brand-logo/`)
}

export const getWorkspaceLogoObject = Effect.fn('getWorkspaceLogoObject')(function* (
  ctx: ServiceCtx,
): Effect.fn.Return<R2ObjectBody | undefined, unknown> {
  const logoKey = yield* getWorkspaceBrandLogoR2Key(ctx.db, ctx.workspaceId)
  if (!isNonEmptyText(logoKey) || !ownsLogoKey(ctx.workspaceId, logoKey)) {
    return undefined
  }
  return (yield* Effect.promise(async () => ctx.r2.get(logoKey))) ?? undefined
})
