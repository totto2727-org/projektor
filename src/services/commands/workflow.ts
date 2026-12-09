import { Effect, Predicate, Schema } from 'effect'
import type { Digest } from 'effect/crypto'

import { decodeEffectWith } from '#contracts/inputs/common.ts'
import { GetWorkflowSchema } from '#contracts/inputs/workflow.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { sha256Hex } from '#contracts/sha256.ts'

import { WORKFLOW_SPEC } from './workflow-content.ts'

/*
 * PROJ-933: agents re-fetch the ~1k token workflow spec every session even though it
 * rarely changes. `version` is a stable content hash of everything get_workflow returns (title,
 * description and body); a caller that
 * already holds it can pass it back as `ifVersion` and get `{ unchanged: true, version }`
 * instead of the full spec.
 */

const HEX_DIGITS_PER_BYTE = 2
const VERSION_HASH_LENGTH = 12

/**
 * Calculate the stable short version of a workflow payload.
 * @param {string} content The serialized workflow payload.
 * @returns {Effect.Effect<string, unknown>} The leading hexadecimal digits of its SHA-256 digest.
 */
export const hashWorkflowContent = function hashWorkflowContent(
  content: string,
): Effect.Effect<string, never, Digest.Digest> {
  return sha256Hex(content, VERSION_HASH_LENGTH / HEX_DIGITS_PER_BYTE)
}

/*
 * The full returned payload, built once: the spec is a compile-time constant. The version
 * hashes exactly this object, so a change to the title or description bumps it too.
 */
const WORKFLOW_PAYLOAD = fieldsInOrder([
  ['title', WORKFLOW_SPEC.title],
  ['description', WORKFLOW_SPEC.description],
  ['content', WORKFLOW_SPEC.body.trim()],
])

type WorkflowResult =
  | { unchanged: boolean; version: string; title?: never; description?: never; content?: never }
  | (typeof WORKFLOW_PAYLOAD & { version: string; unchanged?: never })

const WorkflowRequest = Schema.UndefinedOr(GetWorkflowSchema)
const decodeWorkflowRequest = Schema.decodeUnknownResult(WorkflowRequest)
const SERIALIZED_WORKFLOW = JSON.stringify(WORKFLOW_PAYLOAD)

// Hashed lazily once per isolate. Not exported directly — callers (including routes/mcp.ts's
// `initialize` instructions) go through getWorkflow() below, the one service entry point.
// A failed hash is not cached, so a transient failure doesn't stick for the isolate.
const workflowVersions = new Map<string, string>()

const getWorkflowVersion = Effect.fn('getWorkflowVersion')(function* (): Effect.fn.Return<
  string,
  unknown,
  Digest.Digest
> {
  const cached = workflowVersions.get(SERIALIZED_WORKFLOW)
  if (Predicate.isNotNullish(cached)) {
    return cached
  }
  const version = yield* hashWorkflowContent(SERIALIZED_WORKFLOW)
  workflowVersions.set(SERIALIZED_WORKFLOW, version)
  return version
})

export const getWorkflow = Effect.fn('getWorkflow')(function* (
  raw?: unknown,
): Effect.fn.Return<WorkflowResult, unknown, Digest.Digest> {
  const data = yield* decodeEffectWith(decodeWorkflowRequest, raw)
  const version = yield* getWorkflowVersion()
  if (data?.ifVersion === version) {
    return { unchanged: true, version }
  }

  return { ...WORKFLOW_PAYLOAD, version }
})
