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

import { Predicate } from 'effect'

import { SECONDS_PER_DAY, currentEpochSeconds } from '#contracts/time.ts'

export type WikiFreshnessState = 'fresh' | 'stale' | 'unverified'

export interface WikiFreshness {
  state: WikiFreshnessState
  /*
   * Unix seconds the page became (or would become) stale — the verify_interval due
   * date, when that's what drove the "stale" state. null when staleness came from an
   * explicit status (no time-based due date to report) or the state isn't "stale".
   */
  staleSince: number | null
}

export interface ComputeFreshnessInput {
  verifiedAt: number | null
  verifyInterval: number | null
  status: string | null
  // Unix seconds; defaults to the real current time. Overridable for tests.
  now?: number
}

const computeDueAt = function computeDueAt(
  verifiedAt: number | null,
  verifyInterval: number | null,
): number | undefined {
  if (Predicate.isNullish(verifyInterval) || Predicate.isNullish(verifiedAt)) {
    return undefined
  }
  return verifiedAt + verifyInterval * SECONDS_PER_DAY
}

/*
 * A verify_interval/verifiedAt due date reached-or-passed, once there's no explicit
 * status override (see computeFreshness) and the page has been verified at least once.
 */
const computeTimeBasedFreshness = function computeTimeBasedFreshness(
  dueAt: number | undefined,
  now: number,
): WikiFreshness {
  if (Predicate.isNotNullish(dueAt) && dueAt <= now) {
    return { state: 'stale', staleSince: dueAt }
  }
  // oxlint-disable-next-line unicorn/no-null -- Wiki freshness responses use null when no staleness timestamp exists.
  return { state: 'fresh', staleSince: null }
}

/*
 * PROJ-489: null means the page carries neither frontmatter signal (no verify_interval,
 * no status) at all — never fabricate a freshness state for a page that never opted
 * into verification tracking. This mirrors the "field present but null, never
 * fabricated" convention the pre-R7 placeholder in wiki.test.ts established for the
 * `freshness` response field, which this function's return value now serializes into
 * directly (`freshness: computeFreshness(...)`).
 */
export const computeFreshness = function computeFreshness(input: ComputeFreshnessInput): WikiFreshness | null {
  const { verifiedAt, verifyInterval, status } = input
  if (Predicate.isNullish(status) && Predicate.isNullish(verifyInterval)) {
    // oxlint-disable-next-line unicorn/no-null -- Pages without verification settings expose null freshness in detail and search responses.
    return null
  }

  const now = input.now ?? currentEpochSeconds()
  const dueAt = computeDueAt(verifiedAt, verifyInterval)

  /*
   * PRD R7: "status: stale/deprecated" is an independent, explicit staleness signal —
   * it wins outright regardless of whether a verify_interval due date has technically
   * been reached yet (a page can be manually flagged stale/deprecated ahead of its
   * scheduled re-verification).
   */
  if (status === 'stale' || status === 'deprecated') {
    // oxlint-disable-next-line unicorn/no-null -- Wiki freshness responses use null when no staleness timestamp exists.
    return { state: 'stale', staleSince: Predicate.isNotNullish(dueAt) && dueAt <= now ? dueAt : null }
  }

  /*
   * A verify_interval was declared but the page has never been verified at all —
   * distinct from "verified, but overdue" (below).
   */
  if (Predicate.isNotNullish(verifyInterval) && Predicate.isNullish(verifiedAt)) {
    // oxlint-disable-next-line unicorn/no-null -- Wiki freshness responses use null when no staleness timestamp exists.
    return { state: 'unverified', staleSince: null }
  }

  return computeTimeBasedFreshness(dueAt, now)
}
