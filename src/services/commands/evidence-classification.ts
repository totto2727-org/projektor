import { asciiCaseInsensitiveSource } from '#contracts/ascii-case.ts'

/*
 * PROJ-375: classifies a completion report's `verification` text as externally
 * checkable or not — a heuristic, not a real check (no outbound call to GitHub here,
 * that's the deferred "trusted CI/webhook" follow-up). A CI run URL, a PR URL, a
 * commit/comparison URL, or a bare git SHA all point at something a human (or a
 * future automated check) could independently open and verify; plain prose like
 * "ran the tests locally" can't be resolved by anyone but the agent that wrote it.
 */
const RESOLVABLE_URL_PATTERN = new RegExp(
  `${asciiCaseInsensitiveSource('http')}[sS]?://\\S*/(?:${asciiCaseInsensitiveSource('pull')}[sS]?|${asciiCaseInsensitiveSource('actions/runs')}|${asciiCaseInsensitiveSource('commit')}|${asciiCaseInsensitiveSource('compare')})/\\S+`,
  'u',
)
const COMMIT_SHA_PATTERN = /\b[0-9a-fA-F]{7,40}\b/u

export const isExternallyVerifiableEvidence = function isExternallyVerifiableEvidence(verification: string): boolean {
  return RESOLVABLE_URL_PATTERN.test(verification) || COMMIT_SHA_PATTERN.test(verification)
}
