import { String, Predicate, Effect } from 'effect'

import { ISSUE_REF_PATTERN } from '#contracts/issue-ref.ts'
import { findIssueIdByRef } from '#services/issues.ts'

import { NotFoundError } from './errors.ts'
import type { ServiceCtx } from './types.ts'

/**
 * Accept either identifier in an `:issueId` path segment.
 *
 * PROJ-438: only `GET /api/issues/:id` understood a ref, so a browser landing on
 * /projects/KEY/N/… had to resolve the UUID and only then ask for that issue's comments
 * and links — a full round trip of dead time on the critical path, per sub-resource.
 *
 * This resolves within `ctx.workspaceId` only, and answers "not found" for a ref that
 * doesn't, so it can't be used to probe for issues in another workspace.
 *
 * It does NOT check project visibility. Both current callers hand the returned id
 * straight to a service that does (PROJ-311), and duplicating the check here would be a
 * second place to get it wrong. If you add a caller, confirm that holds for yours too —
 * an id from this function is workspace-scoped and nothing more.
 *
 * @param {ServiceCtx} ctx Current workspace and caller credentials.
 * @param {string} param Issue ID or project reference.
 * @param {string} [notFoundMessage] Message for a reference with no issue in the workspace.
 * @returns {Promise<string>} The original ID or the resolved reference ID.
 */
export const resolveIssueIdParam = async function resolveIssueIdParam(
  ctx: ServiceCtx,
  param: string,
  notFoundMessage = 'Issue not found',
): Promise<string> {
  const match = param.match(ISSUE_REF_PATTERN)
  if (!match) {
    return param
  }

  const id = await Effect.runPromise(findIssueIdByRef(ctx.db, ctx.workspaceId, param))
  if (Predicate.isNullish(id) || String.isEmpty(id)) {
    throw new NotFoundError(notFoundMessage)
  }
  return id
}
