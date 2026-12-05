/*
 * PROJ-489 (R7): freshness is a derived/computed property, not a stored column — it
 * depends on "now" at read time, so the same page can flip from fresh to stale between
 * two reads with no write happening in between. This is intentionally a pure function
 * (no ctx/db) so it's trivially unit-testable and reusable verbatim across every surface
 * that needs it: search ranking + result serialization (services/wiki.ts#searchWiki),
 * the page-detail response (services/wiki.ts#getWikiPage, for the UI header), and
 * list_stale_pages' filter logic mirrors the same rule in SQL (kept in lockstep by hand,
 * see services/wiki.ts#staleWikiPageCondition).
 */

import { Option, Predicate } from 'effect'

import { SECONDS_PER_DAY, currentEpochSeconds } from '#contracts/time.ts'
import type { ComputedWikiFreshness } from '#contracts/wiki-freshness.ts'

export interface ComputeFreshnessInput {
  verifiedAt: number | undefined
  verifyInterval: number | undefined
  status: string | undefined
  // Unix seconds; defaults to the real current time. Overridable for tests.
  now?: number
}

const computeDueAt = function computeDueAt(
  verifiedAt: number | undefined,
  verifyInterval: number | undefined,
): number | undefined {
  if (Predicate.isNullish(verifyInterval) || Predicate.isNullish(verifiedAt)) {
    return undefined
  }
  return verifiedAt + verifyInterval * SECONDS_PER_DAY
}

export const computeFreshness = function computeFreshness(input: ComputeFreshnessInput): ComputedWikiFreshness {
  const { verifiedAt, verifyInterval, status } = input
  if (Predicate.isNullish(status) && Predicate.isNullish(verifyInterval)) {
    return Option.none()
  }

  const now = input.now ?? currentEpochSeconds()
  const dueAt = computeDueAt(verifiedAt, verifyInterval)
  const overdue = Option.filter(Option.fromUndefinedOr(dueAt), (due) => due <= now)

  /*
   * PRD R7: "status: stale/deprecated" is an independent, explicit staleness signal —
   * it wins outright regardless of whether a verify_interval due date has technically
   * been reached yet (a page can be manually flagged stale/deprecated ahead of its
   * scheduled re-verification).
   */
  if (status === 'stale' || status === 'deprecated') {
    return Option.some({ state: 'stale', staleSince: overdue })
  }

  /*
   * A verify_interval was declared but the page has never been verified at all —
   * distinct from "verified, but overdue" (below).
   */
  if (Predicate.isNotNullish(verifyInterval) && Predicate.isNullish(verifiedAt)) {
    return Option.some({ state: 'unverified', staleSince: Option.none() })
  }

  return Option.some({ state: Option.isSome(overdue) ? 'stale' : 'fresh', staleSince: overdue })
}
