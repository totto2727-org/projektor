import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

import { SQLITE_TRUE } from '#db/sqlite-boolean.ts'

import { users, workspaces } from './core.ts'
import { issues } from './issues.ts'
import { projects } from './projects.ts'

const feedbackSourcesColumns = {
  id: text('id').primaryKey().notNull(),
  tokenHash: text('token_hash').notNull(),
  workspaceId: text('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  projectId: text('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  description: text('description'),
  isActive: integer('is_active').notNull().default(SQLITE_TRUE),
  allowedOrigins: text('allowed_origins'),
  createdBy: text('created_by')
    .notNull()
    .references(() => users.id, { onDelete: 'no action' }),
  createdAt: integer('created_at').notNull(),
  revokedAt: integer('revoked_at'),
}

export const feedbackSources = sqliteTable('feedback_sources', feedbackSourcesColumns, (table) => [
  uniqueIndex('idx_feedback_sources_token_hash').on(table.tokenHash),
  index('idx_feedback_sources_project').on(table.projectId),
])

const feedbackColumns = {
  id: text('id').primaryKey().notNull(),
  sourceId: text('source_id')
    .notNull()
    .references(() => feedbackSources.id, { onDelete: 'cascade' }),
  workspaceId: text('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  projectId: text('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  rating: integer('rating'),
  ratingScale: text('rating_scale'),
  body: text('body'),
  submitterLabel: text('submitter_label'),
  sourceUrl: text('source_url'),
  appVersion: text('app_version'),
  status: text('status').notNull().default('new'),
  linkedIssueId: text('linked_issue_id').references(() => issues.id, { onDelete: 'set null' }),
  createdAt: integer('created_at').notNull(),
}

export const feedback = sqliteTable('feedback', feedbackColumns, (table) => [
  index('idx_feedback_source_status').on(table.sourceId, table.status),
  index('idx_feedback_project_status').on(table.projectId, table.status),
])
