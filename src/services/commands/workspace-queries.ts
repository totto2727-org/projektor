import countWorkspaceProjectsQuery from './sql/count-workspace-projects.sql'
import deleteProvisioningRemovalQuery from './sql/delete-provisioning-removal.sql'
import deleteWorkspaceMemberQuery from './sql/delete-workspace-member.sql'
import findUserIdByEmailQuery from './sql/find-user-id-by-email.sql'
import findWorkspaceIdBySlugQuery from './sql/find-workspace-id-by-slug.sql'
import findWorkspaceMemberIdQuery from './sql/find-workspace-member-id.sql'
import findWorkspaceSlugByIdQuery from './sql/find-workspace-slug-by-id.sql'
import insertApiTokenQuery from './sql/insert-api-token.sql'
import insertUserQuery from './sql/insert-user.sql'
import insertWorkspaceMemberQuery from './sql/insert-workspace-member.sql'
import insertWorkspaceQuery from './sql/insert-workspace.sql'
import updateWorkspaceMemberRoleQuery from './sql/update-workspace-member-role.sql'
import updateWorkspaceNameQuery from './sql/update-workspace-name.sql'
import upsertProvisioningRemovalQuery from './sql/upsert-provisioning-removal.sql'

export const workspaceQueries = {
  countWorkspaceProjectsQuery,
  deleteProvisioningRemovalQuery,
  deleteWorkspaceMemberQuery,
  findUserIdByEmailQuery,
  findWorkspaceIdBySlugQuery,
  findWorkspaceMemberIdQuery,
  findWorkspaceSlugByIdQuery,
  insertApiTokenQuery,
  insertUserQuery,
  insertWorkspaceMemberQuery,
  insertWorkspaceQuery,
  updateWorkspaceMemberRoleQuery,
  updateWorkspaceNameQuery,
  upsertProvisioningRemovalQuery,
}
