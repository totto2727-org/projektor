import { MutableRef, Predicate } from 'effect'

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
  clear: () => void
}

const DEFAULT_MAX_LOCAL_ENTRIES = 256

export const createLocalCache = function createLocalCache<T>(
  ttlMs: number,
  maxEntries = DEFAULT_MAX_LOCAL_ENTRIES,
): LocalCache<T> {
  const store = new Map<string, { value: T; expiresAt: number }>()
  return {
    get(key): T | undefined {
      const hit = store.get(key)
      if (!hit) {
        return undefined
      }
      if (hit.expiresAt <= currentEpochMilliseconds()) {
        store.delete(key)
        return undefined
      }
      return hit.value
    },
    set(key, value) {
      store.delete(key)
      if (store.size >= maxEntries) {
        const oldestKey = store.keys().next().value
        if (Predicate.isNotNullish(oldestKey)) {
          store.delete(oldestKey)
        }
      }
      store.set(key, { value, expiresAt: currentEpochMilliseconds() + ttlMs })
    },
    invalidate(key) {
      store.delete(key)
    },
    clear() {
      store.clear()
    },
  }
}

export interface ScopedLocalCache<Scope extends object, T> {
  get: (scope: Scope, key: string) => T | undefined
  set: (scope: Scope, key: string, value: T) => void
  invalidate: (scope: Scope, key: string) => void
  clear: () => void
}

export const createScopedLocalCache = function createScopedLocalCache<Scope extends object, T>(
  ttlMs: number,
  maxEntries = DEFAULT_MAX_LOCAL_ENTRIES,
): ScopedLocalCache<Scope, T> {
  const scopes = MutableRef.make(new WeakMap<Scope, LocalCache<T>>())
  const cacheFor = (scope: Scope): LocalCache<T> => {
    const map = MutableRef.get(scopes)
    const existing = map.get(scope)
    if (existing) {
      return existing
    }
    const created = createLocalCache<T>(ttlMs, maxEntries)
    map.set(scope, created)
    return created
  }
  return {
    get: (scope, key) => MutableRef.get(scopes).get(scope)?.get(key),
    set: (scope, key, value) => {
      cacheFor(scope).set(key, value)
    },
    invalidate: (scope, key) => {
      MutableRef.get(scopes).get(scope)?.invalidate(key)
    },
    clear: () => {
      MutableRef.set(scopes, new WeakMap<Scope, LocalCache<T>>())
    },
  }
}
