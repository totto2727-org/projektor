import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import type { Issue } from '#contracts/web-schemas/issues.ts'
import type { RequestScope } from '#core/web/scope.ts'

export const workspace = {
  id: 'workspace-a',
  slug: 'workspace',
  name: 'Workspace',
  role: 'member' as const,
}
export const project = {
  id: 'project-a',
  name: 'Project A',
  key: 'A',
  slug: 'a',
  description: 'Project description',
  workspace_id: workspace.id,
  workspace_name: workspace.name,
  workspace_slug: workspace.slug,
  open_issue_count: 1,
  backlog_issue_count: 0,
  // oxlint-disable-next-line unicorn/no-null -- Active project DTOs have no archive timestamp.
  archived_at: null,
  created_at: 1,
  updated_at: 1,
}
export const secondProject = { ...project, id: 'project-b', key: 'B', name: 'Project B' }
export const scope: RequestScope = {
  user: { id: 'user-a', email: 'user@example.test', name: 'User' },
  workspaces: [workspace],
  projects: [project, secondProject],
  selection: { kind: 'workspace', workspace },
}
export const issue = function issue(overrides: Partial<Issue> = {}): Issue {
  return {
    id: 'issue-a',
    number: 1,
    title: 'Original issue',
    body: '**Original description**',
    priority: 'medium',
    project_id: project.id,
    project_key: project.key,
    project_name: project.name,
    status_id: 'todo',
    status_key: 'todo',
    status_name: 'Todo',
    status_category: 'todo',
    // oxlint-disable-next-line unicorn/no-null -- The issue DTO represents an unset type_id as null.
    type_id: null,
    // oxlint-disable-next-line unicorn/no-null -- The issue DTO represents an unset type_key as null.
    type_key: null,
    // oxlint-disable-next-line unicorn/no-null -- The issue DTO represents an unset type_name as null.
    type_name: null,
    // oxlint-disable-next-line unicorn/no-null -- The issue DTO represents an unset parent_id as null.
    parent_id: null,
    // oxlint-disable-next-line unicorn/no-null -- The issue DTO represents an unset assignee_id as null.
    assignee_id: null,
    // oxlint-disable-next-line unicorn/no-null -- The issue DTO represents an unset assignee_name as null.
    assignee_name: null,
    // oxlint-disable-next-line unicorn/no-null -- The issue DTO represents an unset sprint_id as null.
    sprint_id: null,
    created_at: 1,
    updated_at: 1,
    reviewTargets: [],
    customFields: [{ key: 'story_points', label: 'Story points', type: 'number', value: '3' }],
    workspaceSlug: workspace.slug,
    ...overrides,
  }
}
export const statuses = [
  // oxlint-disable-next-line unicorn/no-null -- The todo status has no configured color in the DTO.
  { id: 'todo', key: 'todo', name: 'Todo', category: 'todo', color: null },
  // oxlint-disable-next-line unicorn/no-null -- The done status has no configured color in the DTO.
  { id: 'done', key: 'done', name: 'Done', category: 'done', color: null },
]
export const taskTypes = [{ id: 'epic-type', key: 'epic', name: 'Epic' }]
export const comment = {
  id: 'comment-a',
  body: 'Existing comment',
  author_id: 'user-a',
  author_name: 'User',
  author_email: 'user@example.test',
  created_at: 1,
}

export const issueIdentity = function issueIdentity(
  workspaceSlug: string,
  issueId: string,
): { issueId: string; workspaceSlug: string } {
  return fieldsInOrder([
    ['workspaceSlug', workspaceSlug],
    ['issueId', issueId],
  ])
}
