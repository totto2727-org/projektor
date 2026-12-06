import { flattenError } from 'zod'

import { GetWorkflowSchema } from '#contracts/inputs/workflow.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { sha256Hex } from '#contracts/sha256.ts'

import { ValidationError } from './errors.ts'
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
 * @returns {Promise<string>} The leading hexadecimal digits of its SHA-256 digest.
 */
export const hashWorkflowContent = async function hashWorkflowContent(content: string): Promise<string> {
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

const WorkflowRequest = GetWorkflowSchema.optional()
const SERIALIZED_WORKFLOW = JSON.stringify(WORKFLOW_PAYLOAD)

// Hashed lazily once per isolate. Not exported directly — callers (including routes/mcp.ts's
// `initialize` instructions) go through getWorkflow() below, the one service entry point.
// A rejected hash is not cached, so a transient failure doesn't stick for the isolate.
const workflowVersions = new Map<string, Promise<string>>()

const getWorkflowVersion = async function getWorkflowVersion(): Promise<string> {
  const cached = workflowVersions.get(SERIALIZED_WORKFLOW)
  if (cached) {
    return cached
  }
  const version = hashWorkflowContent(SERIALIZED_WORKFLOW)
  workflowVersions.set(SERIALIZED_WORKFLOW, version)
  try {
    return await version
  } catch (error) {
    workflowVersions.delete(SERIALIZED_WORKFLOW)
    throw error
  }
}

export const getWorkflow = async function getWorkflow(raw?: unknown): Promise<WorkflowResult> {
  const result = WorkflowRequest.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(flattenError(result.error))
  }
  const version = await getWorkflowVersion()
  if (result.data?.ifVersion === version) {
    return { unchanged: true, version }
  }

  return { ...WORKFLOW_PAYLOAD, version }
}
