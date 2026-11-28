import { Effect } from 'effect'

import * as cache from './cache.ts'
import type { ServiceCtx } from './types.ts'

const WS_META_TTL = 60
const WS_META_LOCAL_TTL_MS = 5000

interface WorkspaceCatalogCache<Row> {
  list: (ctx: ServiceCtx) => Promise<Row[]>
  invalidate: (ctx: ServiceCtx) => Promise<void>
}

export const createWorkspaceCatalogCache = function createWorkspaceCatalogCache<Row, Error>(
  catalog: string,
  query: (db: D1Database, workspaceId: string) => Effect.Effect<Row[], Error>,
): WorkspaceCatalogCache<Row> {
  const localCache = cache.createLocalCache<Row[]>(WS_META_LOCAL_TTL_MS)
  const key = (workspaceId: string): string => `ws-meta:${workspaceId}:${catalog}`
  return {
    async list(ctx: ServiceCtx): Promise<Row[]> {
      const cacheKey = key(ctx.workspaceId)
      const local = localCache.get(cacheKey)
      if (local) {
        return local
      }
      const cached = await cache.get<Row[]>(ctx.kv, cacheKey)
      if (cached) {
        localCache.set(cacheKey, cached)
        return cached
      }
      // oxlint-disable-next-line rules/no-effect-runtime-run -- The Promise catalog reads D1 only after both caches miss and fills KV before publishing the local result.
      const result = await Effect.runPromise(query(ctx.db, ctx.workspaceId))
      await cache.set(ctx.kv, cacheKey, { value: result, ttlSeconds: WS_META_TTL })
      localCache.set(cacheKey, result)
      return result
    },
    async invalidate(ctx: ServiceCtx): Promise<void> {
      const cacheKey = key(ctx.workspaceId)
      await cache.invalidate(ctx.kv, cacheKey)
      localCache.invalidate(cacheKey)
    },
  }
}
