import { Effect } from 'effect'

import * as cache from './cache.ts'
import type { ServiceCtx } from './types.ts'

const WS_META_TTL = 60
const WS_META_LOCAL_TTL_MS = 5000

interface WorkspaceCatalogCache<Row, Error> {
  list: (ctx: ServiceCtx) => Effect.Effect<Row[], Error>
  invalidate: (ctx: ServiceCtx) => Promise<void>
}

export const createWorkspaceCatalogCache = function createWorkspaceCatalogCache<Row, Error>(
  catalog: string,
  query: (db: D1Database, workspaceId: string) => Effect.Effect<Row[], Error>,
): WorkspaceCatalogCache<Row, Error> {
  const localCache = cache.createScopedLocalCache<D1Database, Row[]>(WS_META_LOCAL_TTL_MS)
  const key = (workspaceId: string): string => `ws-meta:${workspaceId}:${catalog}`
  const list = Effect.fn('listWorkspaceCatalog')(function* (ctx: ServiceCtx): Effect.fn.Return<Row[], Error> {
    const cacheKey = key(ctx.workspaceId)
    const local = localCache.get(ctx.db, cacheKey)
    if (local) {
      return local
    }
    const cached = yield* Effect.promise(async () => cache.get<Row[]>(ctx.kv, cacheKey))
    if (cached) {
      localCache.set(ctx.db, cacheKey, cached)
      return cached
    }
    const result = yield* query(ctx.db, ctx.workspaceId)
    yield* Effect.promise(async () => cache.set(ctx.kv, cacheKey, { value: result, ttlSeconds: WS_META_TTL }))
    localCache.set(ctx.db, cacheKey, result)
    return result
  }, Effect.uninterruptible)
  return {
    list,
    async invalidate(ctx: ServiceCtx): Promise<void> {
      const cacheKey = key(ctx.workspaceId)
      await cache.invalidate(ctx.kv, cacheKey)
      localCache.invalidate(ctx.db, cacheKey)
    },
  }
}
