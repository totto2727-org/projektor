import { describe, expect, test } from '@effect/vitest'
import { Schema } from 'effect'

import { computeFreshness } from '#commands/wiki-freshness.ts'
import type { ComputeFreshnessInput } from '#commands/wiki-freshness.ts'
import { WikiFreshnessSchema } from '#contracts/wiki-freshness.ts'
import { runTestEffect } from '#tests/run-effect.ts'

const decodeWireFreshness = Schema.decodeEffect(Schema.optional(WikiFreshnessSchema))
const publicFreshness = async (input: ComputeFreshnessInput): Promise<typeof WikiFreshnessSchema.Type | undefined> =>
  runTestEffect(decodeWireFreshness(computeFreshness(input)))

const unstampedPage = { verifiedAt: undefined, verifyInterval: undefined, status: undefined }

// PROJ-489 (R7): verification stamps + computed staleness surfacing.
describe('computed Wiki freshness wire contract (PROJ-489)', () => {
  test('returns no freshness when the page has neither verify_interval nor status', async () => {
    await expect(publicFreshness(unstampedPage)).resolves.toBeUndefined()
  })

  test("returns 'unverified' when verify_interval is set but verified_at is absent", async () => {
    await expect(publicFreshness({ ...unstampedPage, verifyInterval: 30, now: 1_000_000 })).resolves.toStrictEqual({
      state: 'unverified',
    })
  })

  test("returns 'fresh' when verify_interval hasn't elapsed since verified_at", async () => {
    const now = 1_000_000
    // 10 days ago
    const verifiedAt = now - 10 * 86_400

    await expect(publicFreshness({ ...unstampedPage, verifiedAt, verifyInterval: 30, now })).resolves.toStrictEqual({
      state: 'fresh',
    })
  })

  test("returns 'stale' with staleSince once verify_interval has elapsed since verified_at", async () => {
    const now = 1_000_000
    // 40 days ago
    const verifiedAt = now - 40 * 86_400
    const dueAt = verifiedAt + 30 * 86_400

    await expect(publicFreshness({ ...unstampedPage, verifiedAt, verifyInterval: 30, now })).resolves.toStrictEqual({
      staleSince: dueAt,
      state: 'stale',
    })
  })

  test('treats an explicit status: stale as stale regardless of verify_interval', async () => {
    await expect(publicFreshness({ ...unstampedPage, status: 'stale', now: 1_000_000 })).resolves.toStrictEqual({
      state: 'stale',
    })
  })

  test("treats an explicit status: deprecated as stale even when verify_interval hasn't elapsed yet", async () => {
    const now = 1_000_000
    // Verified yesterday
    const verifiedAt = now - 1 * 86_400

    await expect(
      publicFreshness({ verifiedAt, verifyInterval: 365, status: 'deprecated', now }),
    ).resolves.toStrictEqual({
      state: 'stale',
    })
  })

  test('treats status: current with no verify_interval as fresh', async () => {
    await expect(publicFreshness({ ...unstampedPage, status: 'current', now: 1_000_000 })).resolves.toStrictEqual({
      state: 'fresh',
    })
  })
})
