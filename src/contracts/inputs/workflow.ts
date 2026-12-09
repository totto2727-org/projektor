import { Schema } from 'effect'

const MAX_WORKFLOW_VERSION_LENGTH = 64

/*
 * PROJ-933: `ifVersion` lets a caller skip re-fetching the workflow spec when they
 * already hold the current content hash. Optional — an absent/mismatched value just
 * returns the full spec (see services/workflow.ts).
 */
const WorkflowVersion = Schema.String.check(Schema.isMaxLength(MAX_WORKFLOW_VERSION_LENGTH)).annotate({
  description:
    'A version previously returned by get_workflow. If it matches the current version, ' +
    'the response is `{ unchanged: true, version }` instead of the full spec.',
})

export const GetWorkflowSchema = Schema.Struct({
  ifVersion: Schema.optionalKey(WorkflowVersion),
})
