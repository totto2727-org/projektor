/**
 * Minimal, framework-agnostic example: submit end-user feedback from your own
 * product's client code to a projektor feedback source.
 *
 * The maintained integration tests in src/api/test/feedback-example.test.ts
 * execute this example against the API Worker, including rejection handling.
 */

export interface FeedbackPayload {
  /** -1 or 1 for a "thumbs" ratingScale, or 1-5 for "five_star". */
  rating?: number
  ratingScale?: 'thumbs' | 'five_star'
  /** Free-text comment. At least one of rating or body is required. */
  body?: string
  /** Optional label for who submitted this (e.g. an email or username). */
  submitterLabel?: string
  /** Optional context URL — e.g. the page or generated-content URL this feedback is about. */
  sourceUrl?: string
  appVersion?: string
}

/**
 * POSTs to a projektor feedback source's public submit endpoint.
 *
 * `token` is the public submit token minted for a feedback source (via the
 * create_feedback_source MCP tool or the feedback-sources REST API) — it is
 * meant to be embedded in client-side code, the same trust category as a
 * Sentry DSN or a Stripe publishable key.
 *
 * @param {string} endpoint The public feedback submission URL.
 * @param {string} token The public submit token for that feedback source.
 * @param {FeedbackPayload} feedback The feedback fields to send as JSON.
 * @returns {Promise<{ id: string }>} The ID of the stored feedback item.
 */
export const submitFeedback = async function submitFeedback(
  endpoint: string,
  token: string,
  feedback: FeedbackPayload,
): Promise<{ id: string }> {
  // oxlint-disable-next-line rules/no-fetch -- The standalone feedback example uses platform APIs so it can be copied into any browser client.
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(feedback),
  })
  if (!res.ok) {
    // oxlint-disable-next-line rules/require-tagged-error -- This copyable browser example reports HTTP rejection without a runtime dependency.
    throw new Error(`Feedback submit failed: ${res.status} ${await res.text()}`)
  }
  return res.json()
}
