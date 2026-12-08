import { getIssue } from '#commands/issue-read.ts'
import * as issues from '#commands/issues.ts'
import * as compose from '#commands/playbook-compose.ts'
import * as playbooks from '#commands/playbooks.ts'
import * as activity from '#commands/project-activity.ts'
import * as projects from '#commands/projects.ts'
import * as share from '#commands/share.ts'
import * as sprints from '#commands/sprints.ts'
import * as statuses from '#commands/task-statuses.ts'
import * as types from '#commands/task-types.ts'
import * as workflow from '#commands/workflow.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'

import { effectOperation, globalRead, operation } from './domain-bindings.ts'

export const planningOperations = fieldsInOrder([
  effectOperation('apiListIssues', 'read', issues.listIssues),
  effectOperation('apiResolveIssueIdParam', 'read', issues.resolveIssueIdParam),
  effectOperation('apiGetIssue', 'read', getIssue),
  effectOperation('apiGetIssuesBatch', 'read', issues.getIssuesBatch),
  effectOperation('apiCreateIssue', 'write', issues.createIssue),
  effectOperation('apiUpdateIssue', 'write', issues.updateIssue),
  effectOperation('apiDeleteIssue', 'write', issues.deleteIssue),
  effectOperation('apiGetPrioritizedIssues', 'read', issues.getPrioritizedIssues),
  effectOperation('apiSearchIssues', 'read', issues.searchIssues),
  effectOperation('apiComposePlaybook', 'read', compose.composePlaybook),
  globalRead('apiListPlaybooks', playbooks.listPlaybooks),
  globalRead('apiGetPlaybook', playbooks.getPlaybook),
  globalRead('apiGetWorkflow', workflow.getWorkflow),
  operation('apiListProjectActivity', 'read', activity.listProjectActivity),
  effectOperation('apiListProjectsInWorkspace', 'read', projects.listProjects),
  effectOperation('apiGetProject', 'read', projects.getProject),
  effectOperation('apiGetProjectBySlug', 'read', projects.getProjectBySlug),
  effectOperation('apiResolveProjectIdParam', 'read', projects.resolveProjectKey),
  effectOperation('apiResolveVisibleProjectIdParam', 'read', projects.resolveVisibleProject),
  effectOperation('apiCreateProject', 'write', projects.createProject),
  operation('apiUpdateProject', 'write', projects.updateProject),
  operation('apiDeleteProject', 'write', projects.deleteProject),
  effectOperation('apiCreateShareToken', 'write', share.createShareToken),
  effectOperation('apiRevokeShareToken', 'write', share.revokeShareToken),
  effectOperation('apiListSprints', 'read', sprints.listSprints),
  effectOperation('apiGetSprint', 'read', sprints.getSprint),
  effectOperation('apiCreateSprint', 'write', sprints.createSprint),
  operation('apiUpdateSprint', 'write', sprints.updateSprint),
  operation('apiCompleteSprint', 'write', sprints.completeSprint),
  operation('apiDeleteSprint', 'write', sprints.deleteSprint),
  operation('apiMoveIssuesToSprint', 'write', sprints.moveIssuesToSprint),
  effectOperation('apiListTaskStatuses', 'read', statuses.listTaskStatuses),
  effectOperation('apiCreateTaskStatus', 'write', statuses.createTaskStatus),
  operation('apiUpdateTaskStatus', 'write', statuses.updateTaskStatus),
  operation('apiDeleteTaskStatus', 'write', statuses.deleteTaskStatus),
  effectOperation('apiListTaskTypes', 'read', types.listTaskTypes),
  effectOperation('apiCreateTaskType', 'write', types.createTaskType),
  operation('apiUpdateTaskType', 'write', types.updateTaskType),
  operation('apiDeleteTaskType', 'write', types.deleteTaskType),
])
