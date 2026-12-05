import { BrowserCrypto } from '@effect/platform-browser'
import { eq } from 'drizzle-orm'
import { Effect, Iterable, Predicate, Struct } from 'effect'
import { SecureRandom } from 'effect/crypto'
import { flattenError } from 'zod'

import { BYTES_PER_MEBIBYTE } from '#contracts/file-limits.ts'
import { UpdateWorkspaceBrandSchema, WORKSPACE_BRAND_FIELDS } from '#contracts/inputs/workspace-brand.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import type { WorkspaceBrandOverrides } from '#contracts/workspace-brand.ts'
import type { WorkspaceBrand } from '#db'
import { drizzle, schema } from '#db'
import * as data from '#services'

import {
  ForbiddenError,
  NotFoundError,
  PayloadTooLargeError,
  UnsupportedMediaTypeError,
  ValidationError,
} from './errors.ts'
import type { ServiceCtx } from './types.ts'

const readBrand = async function readBrand(db: D1Database, workspaceId: string): Promise<WorkspaceBrand | undefined> {
  // oxlint-disable-next-line rules/no-effect-runtime-run -- Promise-based brand and logo operations need the stored workspace brand before their conditional writes or reads.
  return Effect.runPromise(data.readWorkspaceBrand(db, workspaceId))
}

const requireStoredBrand = (
  db: D1Database,
  workspaceId: string,
): Effect.Effect<WorkspaceBrand, data.DataQueryError | NotFoundError> =>
  data
    .readWorkspaceBrand(db, workspaceId)
    .pipe(Effect.filterOrFail(Predicate.isNotNullish, () => new NotFoundError('Workspace not found')))

const requireBrandWrite = function requireBrandWrite(ctx: ServiceCtx): void {
  if (ctx.role !== 'owner' && ctx.role !== 'admin') {
    throw new ForbiddenError()
  }
}

const writeBrand = async function writeBrand(ctx: ServiceCtx, brand: WorkspaceBrand): Promise<void> {
  const orm = drizzle(ctx.db, { schema })
  await orm.update(schema.workspaces).set({ brand }).where(eq(schema.workspaces.id, ctx.workspaceId))
}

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

export const getWorkspaceBrandForShare = async function getWorkspaceBrandForShare(
  db: D1Database,
  workspaceId: string,
  workspaceSlug: string,
): Promise<WorkspaceBrandOverrides> {
  const brand = await readBrand(db, workspaceId)
  if (Predicate.isNullish(brand)) {
    throw new NotFoundError('Workspace not found')
  }
  return brandOverrides(brand, workspaceSlug)
}

export const getWorkspaceBrandLogoR2Key = async function getWorkspaceBrandLogoR2Key(
  db: D1Database,
  workspaceId: string,
): Promise<string | undefined> {
  const workspaceBrand = await readBrand(db, workspaceId)
  return workspaceBrand?.logoR2Key ?? undefined
}

export const updateWorkspaceBrand = Effect.fn('updateWorkspaceBrand')(function* (
  ctx: ServiceCtx,
  workspaceSlug: string,
  input: unknown,
): Effect.fn.Return<WorkspaceBrandOverrides, unknown> {
  requireBrandWrite(ctx)
  const parsed = UpdateWorkspaceBrandSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }

  const current = yield* requireStoredBrand(ctx.db, ctx.workspaceId)
  const { clear = [], ...updates } = parsed.data
  const next: WorkspaceBrand = Struct.omit(current, clear)
  Iterable.forEach(WORKSPACE_BRAND_FIELDS, (key) => {
    const value = updates[key]
    if (Predicate.isNotNullish(value)) {
      next[key] = value
    }
  })

  yield* Effect.promise(async () => writeBrand(ctx, next))
  return brandOverrides(next, workspaceSlug)
}, Effect.uninterruptible)

const MAX_LOGO_MEBIBYTES = 2
const MAX_LOGO_SIZE = MAX_LOGO_MEBIBYTES * BYTES_PER_MEBIBYTE
const ALLOWED_LOGO_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])

export const uploadWorkspaceLogo = Effect.fn('uploadWorkspaceLogo')(function* (
  ctx: ServiceCtx,
  file: Readonly<{ size: number; type: string; arrayBuffer: () => Promise<ArrayBuffer> }>,
): Effect.fn.Return<{ ok: true }, unknown> {
  requireBrandWrite(ctx)
  if (file.size > MAX_LOGO_SIZE) {
    return yield* Effect.fail(new PayloadTooLargeError('Logo too large (max 2 MB)'))
  }
  const contentType = file.type || ''
  if (!ALLOWED_LOGO_TYPES.has(contentType)) {
    return yield* Effect.fail(new UnsupportedMediaTypeError('Logo must be PNG, JPEG or WebP'))
  }

  const current = yield* requireStoredBrand(ctx.db, ctx.workspaceId)
  const r2Key = `${ctx.workspaceId}/brand-logo/${yield* SecureRandom.SecureRandom.use((service) => service.uuidV4()).pipe(Effect.provide(BrowserCrypto.layerSecureRandom))}`
  yield* Effect.promise(async () => {
    await ctx.r2.put(r2Key, await file.arrayBuffer(), { httpMetadata: { contentType } })

    try {
      await writeBrand(ctx, { ...current, logoR2Key: r2Key })
    } catch (caughtError) {
      await ctx.r2.delete(r2Key)
      throw caughtError
    }
    const logoKey = current.logoR2Key
    if (isNonEmptyText(logoKey)) {
      try {
        await ctx.r2.delete(logoKey)
      } catch {
        // The new logo is already active. Keep it if removing the old object fails.
      }
    }
  })
  return { ok: true }
}, Effect.uninterruptible)

export const deleteWorkspaceLogo = Effect.fn('deleteWorkspaceLogo')(function* (
  ctx: ServiceCtx,
): Effect.fn.Return<{ ok: true }, unknown> {
  requireBrandWrite(ctx)
  const current = yield* requireStoredBrand(ctx.db, ctx.workspaceId)
  const logoKey = current.logoR2Key
  if (isNonEmptyText(logoKey)) {
    const next = { ...current }
    delete next.logoR2Key
    yield* Effect.promise(async () => writeBrand(ctx, next))
    yield* Effect.promise(async () => ctx.r2.delete(logoKey))
  }
  return { ok: true }
}, Effect.uninterruptible)

const ownsLogoKey = function ownsLogoKey(workspaceId: string, r2Key: string): boolean {
  return r2Key.startsWith(`${workspaceId}/brand-logo/`)
}

export const getWorkspaceLogoObject = async function getWorkspaceLogoObject(
  ctx: ServiceCtx,
): Promise<R2ObjectBody | undefined> {
  const logoKey = await getWorkspaceBrandLogoR2Key(ctx.db, ctx.workspaceId)
  if (!isNonEmptyText(logoKey) || !ownsLogoKey(ctx.workspaceId, logoKey)) {
    return undefined
  }
  return (await ctx.r2.get(logoKey)) ?? undefined
}
