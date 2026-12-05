import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { currentEpochMilliseconds } from '#contracts/time.ts'

export const get = async function get<T>(kv: KVNamespace, key: string): Promise<T | undefined> {
  try {
    return (await kv.get<T>(key, { type: 'json' })) ?? undefined
  } catch (error) {
    hostDiagnostics.error(`[cache] get failed for key "${key}", treating as a cache miss:`, error)
    return undefined
  }
}

export const set = async function set(
  kv: KVNamespace,
  key: string,
  { value, ttlSeconds }: { value: unknown; ttlSeconds: number },
): Promise<void> {
  try {
    await kv.put(key, JSON.stringify(value), { expirationTtl: ttlSeconds })
  } catch (error) {
    hostDiagnostics.error(`[cache] set failed for key "${key}", continuing without caching:`, error)
  }
}

export const invalidate = async function invalidate(kv: KVNamespace, key: string): Promise<void> {
  try {
    await kv.delete(key)
  } catch (error) {
    hostDiagnostics.error(`[cache] invalidate failed for key "${key}", entry may be stale until TTL expiry:`, error)
  }
}

export interface LocalCache<T> {
  get: (key: string) => T | undefined
  set: (key: string, value: T) => void
  invalidate: (key: string) => void
}

export const createLocalCache = function createLocalCache<T>(ttlMs: number): LocalCache<T> {
  const store = new Map<string, { value: T; expiresAt: number }>()
  return {
    get(key) {
      const hit = store.get(key)
      return hit && hit.expiresAt > currentEpochMilliseconds() ? hit.value : undefined
    },
    set(key, value) {
      store.set(key, { value, expiresAt: currentEpochMilliseconds() + ttlMs })
    },
    invalidate(key) {
      store.delete(key)
    },
  }
}
