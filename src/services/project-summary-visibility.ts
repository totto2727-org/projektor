import { fieldsInOrder } from '#contracts/ordered-fields.ts'

import type { ProjectSummaryVisibility } from './types.ts'

/**
 * Trusted application policy for project catalogs across workspace memberships.
 * The generic summary query still applies membership and archive filtering itself.
 *
 * @param {string} userId The authenticated user whose project grants are visible.
 * @returns {ProjectSummaryVisibility} The bound owner/admin and group-grant predicate.
 */
export const projectSummaryVisibility = function projectSummaryVisibility(userId: string): ProjectSummaryVisibility {
  return fieldsInOrder([
    [
      'sql',
      `wm.role IN ('owner','admin') OR EXISTS (
      SELECT 1 FROM user_group_members ugm
      JOIN group_project_grants gpg ON gpg.group_id = ugm.group_id
      WHERE ugm.user_id = ? AND gpg.project_id = p.id)`,
    ],
    ['bindings', [userId]],
  ])
}
