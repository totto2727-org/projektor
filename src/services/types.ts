import type { WorkspaceBrand } from '#db'
import type { SqlPredicate } from '#db/reylo.ts'
import type { Role } from '#types'

export interface Project {
  id: string
  workspaceId: string
  name: string
  key: string
  slug: string | null
  description: string | null
  archivedAt: number | null
  agentWipLimit: number | null
  createdAt: number
  updatedAt: number
}

export interface Workspace {
  id: string
  name: string
  slug: string
  createdAt: number
  brand: WorkspaceBrand
}

export interface WorkspaceMemberRelation {
  workspaceId: string
  userId: string
  role: Role
  joinedAt: number
}

/** Relational projection, retaining the existing catalog column names. */
export interface ProjectSummary {
  id: string
  name: string
  key: string
  slug: string | null
  description: string | null
  workspace_id: string
  workspace_name: string
  workspace_slug: string
  open_issue_count: number
  backlog_issue_count: number
  archived_at: number | null
  created_at: number
  updated_at: number
}

export interface ProjectListOptions {
  includeArchived?: boolean
  /** An app-authorized predicate against projects, not a role decision. */
  visibility?: SqlPredicate
}

/**
 * Trusted app-authored SQL against aliases p (projects) and wm (membership).
 * This must never come from a request parameter. Policy and its bindings belong
 * to the calling app. The query itself still requires the user's membership.
 */
export interface ProjectSummaryVisibility {
  sql: string
  bindings: string[]
}

export interface WorkspaceMembership {
  id: string
  name: string
  slug: string
  createdAt: number
  role: Role
}

export interface WorkspaceMember {
  id: string
  email: string
  name: string
  avatarUrl: string | null
  role: Role
  joinedAt: number
}

export interface WorkspaceTokenMetadata {
  id: string
  name: string
  scopes: string[]
  createdAt: number
  lastUsedAt?: number
  expiresAt?: number
}
