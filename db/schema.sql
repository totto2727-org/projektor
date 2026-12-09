create virtual table issues_fts USING fts5(
  issue_id UNINDEXED,
  workspace_id UNINDEXED,
  title,
  body
);

CREATE TABLE rate_limit (
  key          TEXT    PRIMARY KEY,
  count        INTEGER NOT NULL,
  window_start INTEGER NOT NULL
);

CREATE TABLE share_tokens (
  id TEXT PRIMARY KEY,
  issue_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`name` text NOT NULL,
	`avatar_url` text,
	`created_at` integer NOT NULL
);

create virtual table "wiki_fts" USING fts5(
  page_id UNINDEXED,
  workspace_id UNINDEXED,
  title,
  content,
  tags
);

CREATE TABLE `workspaces` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`slug` text NOT NULL,
	`created_at` integer NOT NULL
, brand TEXT NOT NULL DEFAULT '{}');

CREATE TABLE `activity` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`actor_id` text,
	`action` text NOT NULL,
	`diff` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`actor_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);

CREATE TABLE "api_tokens" (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT,
  user_id TEXT,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL,
  last_used_at INTEGER,
  expires_at INTEGER,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE no action ON DELETE set null
);

CREATE TABLE `enabled_plugins` (
	`workspace_id` text NOT NULL,
	`plugin_id` text NOT NULL,
	`config` text DEFAULT '{}' NOT NULL,
	`enabled_at` integer NOT NULL,
	PRIMARY KEY(`workspace_id`, `plugin_id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE TABLE `projects` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`key` text NOT NULL,
	`description` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL, agent_wip_limit INTEGER, `slug` text, archived_at INTEGER,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE TABLE `custom_field_definitions` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE CASCADE,
	`project_id` text REFERENCES `projects`(`id`) ON DELETE CASCADE,
	`key` text NOT NULL,
	`label` text NOT NULL,
	`type` text NOT NULL CHECK(`type` IN ('text','number','select','date','user')),
	`options` text,
	`created_at` integer NOT NULL
, `is_internal` integer NOT NULL DEFAULT 1);

CREATE TABLE `feedback_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`workspace_id` text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE CASCADE,
	`project_id` text NOT NULL REFERENCES `projects`(`id`) ON DELETE CASCADE,
	`name` text NOT NULL,
	`description` text,
	`is_active` integer DEFAULT 1 NOT NULL,
	`allowed_origins` text,
	`created_by` text NOT NULL REFERENCES `users`(`id`) ON DELETE NO ACTION,
	`created_at` integer NOT NULL,
	`revoked_at` integer
);

CREATE TABLE provisioning_removals (
	workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	removed_at INTEGER NOT NULL,
	PRIMARY KEY (workspace_id, user_id)
);

CREATE TABLE sprints (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  goal TEXT,
  status TEXT NOT NULL DEFAULT 'planned',
  start_date INTEGER,
  end_date INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE `task_statuses` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE CASCADE,
	`key` text NOT NULL,
	`name` text NOT NULL,
	`category` text NOT NULL CHECK(`category` IN ('todo','in_progress','done','cancelled')),
	`color` text,
	`position` integer DEFAULT 0 NOT NULL,
	`is_default` integer DEFAULT 0 NOT NULL
, is_review_step INTEGER NOT NULL DEFAULT 0);

CREATE TABLE `task_types` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE CASCADE,
	`key` text NOT NULL,
	`name` text NOT NULL,
	`color` text,
	`icon` text,
	`position` integer DEFAULT 0 NOT NULL,
	`is_default` integer DEFAULT 0 NOT NULL
);

CREATE TABLE `issues` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`project_id` text NOT NULL,
	`number` integer NOT NULL,
	`title` text NOT NULL,
	`body` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'backlog' NOT NULL,
	`priority` text DEFAULT 'none' NOT NULL,
	`assignee_id` text,
	`labels` text DEFAULT '[]' NOT NULL,
	`created_by_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL, `parent_id` text, `type_id` text REFERENCES `task_types`(`id`) ON DELETE SET NULL, `status_id` text REFERENCES `task_statuses`(`id`) ON DELETE SET NULL, status_category TEXT NOT NULL DEFAULT '', sprint_id TEXT REFERENCES sprints(id) ON DELETE SET NULL, completed_at INTEGER, ready_at INTEGER, claimed_at INTEGER, done_at INTEGER, completion_report_at INTEGER, in_review_at INTEGER, review_bounce_count INTEGER NOT NULL DEFAULT 0, `needs_audit` integer DEFAULT false NOT NULL, author_kind TEXT, dor_ready INTEGER, dor_missing TEXT,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`assignee_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);

CREATE TABLE agent_sessions (
  id                TEXT PRIMARY KEY,
  workspace_id      TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  issue_id          TEXT REFERENCES issues(id) ON DELETE SET NULL,
  token_id          TEXT REFERENCES api_tokens(id) ON DELETE SET NULL,
  name              TEXT NOT NULL,
  kind              TEXT NOT NULL DEFAULT 'agent',
  status            TEXT NOT NULL DEFAULT 'active',
  started_at        INTEGER NOT NULL,
  last_heartbeat_at INTEGER NOT NULL,
  ended_at          INTEGER
, auth_method TEXT, credential_id TEXT);

CREATE TABLE agent_messages (
  id            TEXT PRIMARY KEY,
  workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  scope         TEXT NOT NULL,
  agent_id      TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL,
  body          TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);

CREATE TABLE claim_conflicts (
	id TEXT PRIMARY KEY,
	workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
	path TEXT NOT NULL,
	rejected_issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
	rejected_agent_id TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL,
	holding_issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
	holding_agent_id TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL,
	forced INTEGER NOT NULL DEFAULT 0, -- 1 when this was an override (force: true), not a hard rejection
	occurred_at INTEGER NOT NULL
);

CREATE TABLE `custom_field_values` (
	`issue_id` text NOT NULL REFERENCES `issues`(`id`) ON DELETE CASCADE,
	`field_id` text NOT NULL REFERENCES `custom_field_definitions`(`id`) ON DELETE CASCADE,
	`value` text NOT NULL,
	PRIMARY KEY (`issue_id`, `field_id`)
);

CREATE TABLE `feedback` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL REFERENCES `feedback_sources`(`id`) ON DELETE CASCADE,
	`workspace_id` text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE CASCADE,
	`project_id` text NOT NULL REFERENCES `projects`(`id`) ON DELETE CASCADE,
	`rating` integer,
	`rating_scale` text,
	`body` text,
	`submitter_label` text,
	`source_url` text,
	`app_version` text,
	`status` text DEFAULT 'new' NOT NULL,
	`linked_issue_id` text REFERENCES `issues`(`id`) ON DELETE SET NULL,
	`created_at` integer NOT NULL
);

CREATE TABLE `issue_comments` (
	`id` text PRIMARY KEY NOT NULL,
	`issue_id` text NOT NULL,
	`author_id` text NOT NULL,
	`body` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL, author_kind TEXT,
	FOREIGN KEY (`issue_id`) REFERENCES `issues`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);

CREATE TABLE issue_file_claims (
  id            TEXT PRIMARY KEY,
  workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  issue_id      TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  agent_id      TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL,
  path          TEXT NOT NULL,
  claimed_at    INTEGER NOT NULL,
  released_at   INTEGER
, release_reason TEXT);

CREATE TABLE issue_gate_rejections (
	id TEXT PRIMARY KEY,
	workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
	issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
	occurred_at INTEGER NOT NULL
);

CREATE TABLE issue_leases (
  id                TEXT PRIMARY KEY,
  workspace_id      TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  issue_id          TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  agent_session_id  TEXT NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
  claimed_at        INTEGER NOT NULL,
  released_at       INTEGER,
  release_reason    TEXT
);

CREATE TABLE issue_links (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  source_issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  target_issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK(type IN ('blocks', 'relates_to', 'duplicates')),
  created_by_id TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
);

CREATE TABLE user_groups (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE group_project_grants (
  group_id TEXT NOT NULL REFERENCES user_groups(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('viewer','member','admin')),
  PRIMARY KEY (group_id, project_id)
);

CREATE TABLE user_group_members (
  group_id TEXT NOT NULL REFERENCES user_groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_by TEXT NOT NULL REFERENCES users(id),
  added_at INTEGER NOT NULL,
  PRIMARY KEY (group_id, user_id)
);

CREATE TABLE `wiki_notifications` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE CASCADE,
	`user_id` text NOT NULL REFERENCES `users`(`id`) ON DELETE CASCADE,
	`page_id` text NOT NULL,
	`page_slug` text NOT NULL,
	`page_title` text NOT NULL,
	`action` text NOT NULL,
	`actor_id` text REFERENCES `users`(`id`) ON DELETE SET NULL,
	`summary` text NOT NULL,
	`created_at` integer NOT NULL,
	`read_at` integer
);

CREATE TABLE `wiki_pages` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`slug` text NOT NULL,
	`title` text NOT NULL,
	`content` text DEFAULT '' NOT NULL,
	`parent_id` text,
	`created_by_id` text NOT NULL,
	`updated_by_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL, project_id TEXT REFERENCES projects(id) ON DELETE CASCADE, type TEXT, tags TEXT NOT NULL DEFAULT '[]', status TEXT, verified_at INTEGER, verified_by TEXT, owners TEXT NOT NULL DEFAULT '[]', verify_interval INTEGER, is_template INTEGER NOT NULL DEFAULT 0, deleted_at integer, trash_batch_id text, version INTEGER NOT NULL DEFAULT 0, title_fold TEXT, search_rowid INTEGER,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`updated_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);

CREATE TABLE `attachments` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`r2_key` text NOT NULL,
	`filename` text NOT NULL,
	`content_type` text NOT NULL,
	`size` integer NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`created_by_id` text NOT NULL,
	`created_at` integer NOT NULL, `kind` text DEFAULT 'file' NOT NULL, `url` text, `linked_wiki_page_id` text REFERENCES wiki_pages(id) ON DELETE CASCADE, review_status TEXT
  CHECK (review_status IS NULL OR (entity_type = 'issue' AND kind IN ('file', 'url')
    AND review_status IN ('fixing', 'in_review', 'changes_requested', 'done'))),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);

CREATE TABLE wiki_draft_heads (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  page_id TEXT NOT NULL REFERENCES wiki_pages(id) ON DELETE CASCADE,
  revision TEXT NOT NULL,
  PRIMARY KEY (workspace_id, user_id, page_id)
);

CREATE TABLE `wiki_drafts` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE CASCADE,
	`user_id` text NOT NULL REFERENCES `users`(`id`) ON DELETE CASCADE,
	`page_id` text NOT NULL REFERENCES `wiki_pages`(`id`) ON DELETE CASCADE,
	`title` text NOT NULL,
	`content` text NOT NULL,
	`base_revision_id` text,
	`updated_at` integer NOT NULL
);

CREATE TABLE `wiki_links` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE CASCADE,
	`source_page_id` text NOT NULL REFERENCES `wiki_pages`(`id`) ON DELETE CASCADE,
	`target_page_id` text REFERENCES `wiki_pages`(`id`) ON DELETE SET NULL,
	`target_title` text NOT NULL,
	`created_at` integer NOT NULL
, target_fold TEXT, target_text TEXT, target_kind TEXT);

CREATE TABLE `wiki_redirects` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE CASCADE,
	`old_slug` text NOT NULL,
	`page_id` text NOT NULL REFERENCES `wiki_pages`(`id`) ON DELETE CASCADE,
	`created_at` integer NOT NULL
);

CREATE TABLE `wiki_revisions` (
	`id` text PRIMARY KEY NOT NULL,
	`page_id` text NOT NULL,
	`content` text NOT NULL,
	`author_id` text NOT NULL,
	`created_at` integer NOT NULL, title TEXT NOT NULL DEFAULT '', summary TEXT,
	FOREIGN KEY (`page_id`) REFERENCES `wiki_pages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);

CREATE TABLE `wiki_watchers` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE CASCADE,
	`user_id` text NOT NULL REFERENCES `users`(`id`) ON DELETE CASCADE,
	`page_id` text NOT NULL REFERENCES `wiki_pages`(`id`) ON DELETE CASCADE,
	`subtree` integer NOT NULL DEFAULT 0,
	`created_at` integer NOT NULL
);

CREATE TABLE wip_cap_denials (
	id TEXT PRIMARY KEY,
	workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
	project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
	issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
	agent_session_id TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL,
	occurred_at INTEGER NOT NULL
);

CREATE TABLE `workspace_members` (
	`workspace_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text DEFAULT 'member' NOT NULL,
	`joined_at` integer NOT NULL,
	PRIMARY KEY(`workspace_id`, `user_id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE INDEX `activity_entity_idx` ON `activity` (`entity_type`,`entity_id`);

CREATE INDEX `activity_workspace_entity_created_idx` ON `activity` (`workspace_id`, `entity_type`, `created_at`);

CREATE INDEX `activity_workspace_idx` ON `activity` (`workspace_id`);

CREATE INDEX `attachments_workspace_entity_idx` ON `attachments` (`workspace_id`,`entity_type`,`entity_id`);

CREATE INDEX `cfd_workspace_idx` ON `custom_field_definitions` (`workspace_id`);

CREATE UNIQUE INDEX `cfd_ws_proj_key_idx` ON `custom_field_definitions` (`workspace_id`, COALESCE(`project_id`, ''), `key`);

CREATE INDEX `cfv_field_idx` ON `custom_field_values` (`field_id`);

create index group_project_grants_project_idx ON group_project_grants (project_id);

create index idx_agent_messages_scope ON agent_messages(workspace_id, scope, created_at);

create index idx_agent_sessions_credential ON agent_sessions(workspace_id, credential_id, status);

create index idx_agent_sessions_issue ON agent_sessions(issue_id);

create index idx_agent_sessions_ws_status ON agent_sessions(workspace_id, status);

create index idx_attachments_linked_wiki_page ON attachments(linked_wiki_page_id);

create index idx_claim_conflicts_path ON claim_conflicts(workspace_id, path);

create index idx_claim_conflicts_workspace_occurred ON claim_conflicts(workspace_id, occurred_at);

CREATE INDEX `idx_feedback_project_status` ON `feedback` (`project_id`,`status`);

CREATE INDEX `idx_feedback_source_status` ON `feedback` (`source_id`,`status`);

CREATE INDEX `idx_feedback_sources_project` ON `feedback_sources` (`project_id`);

CREATE UNIQUE INDEX `idx_feedback_sources_token_hash` ON `feedback_sources` (`token_hash`);

create unique index idx_file_claims_active
  ON issue_file_claims(workspace_id, path) WHERE released_at IS NULL;

create index idx_file_claims_issue ON issue_file_claims(workspace_id, issue_id);

create index idx_issue_gate_rejections_workspace_occurred ON issue_gate_rejections(workspace_id, occurred_at);

create unique index idx_issue_leases_active
  ON issue_leases(workspace_id, issue_id) WHERE released_at IS NULL;

create index idx_issue_leases_agent ON issue_leases(workspace_id, agent_session_id);

create index idx_issue_leases_issue ON issue_leases(issue_id);

create index idx_issues_sprint ON issues(sprint_id);

create index idx_issues_workspace_claimed_at ON issues(workspace_id, claimed_at);

create index idx_issues_workspace_completed ON issues(workspace_id, completed_at);

create index idx_issues_workspace_done_at ON issues(workspace_id, done_at);

create index idx_issues_workspace_in_review_at ON issues(workspace_id, in_review_at);

CREATE INDEX `idx_issues_workspace_needs_audit` ON `issues` (`workspace_id`,`needs_audit`);

create index idx_issues_workspace_ready_at ON issues(workspace_id, ready_at);

create index idx_issues_ws_created ON issues(workspace_id, created_at DESC, id DESC);

create index idx_issues_ws_project_created ON issues(workspace_id, project_id, created_at DESC, id DESC);

CREATE UNIQUE INDEX `idx_projects_workspace_slug` ON `projects` (`workspace_id`, `slug`) WHERE `slug` IS NOT NULL;

create index idx_projects_ws_key ON projects(workspace_id, key);

create index idx_rate_limit_window_start ON rate_limit(window_start);

create index idx_share_tokens_issue ON share_tokens(issue_id);

create index idx_wiki_links_target_fold_null ON wiki_links(workspace_id) WHERE target_fold IS NULL;

create index idx_wiki_links_ws_target_fold ON wiki_links(workspace_id, target_fold);

create unique index idx_wiki_pages_search_rowid ON wiki_pages(search_rowid);

create index idx_wiki_pages_title_fold_null ON wiki_pages(workspace_id) WHERE title_fold IS NULL;

create index idx_wiki_pages_ws_lower_title
	ON wiki_pages(workspace_id, lower(title)) WHERE deleted_at IS NULL;

create index idx_wiki_pages_ws_title_fold ON wiki_pages(workspace_id, title_fold);

create index idx_wiki_revisions_page_created ON wiki_revisions(page_id, created_at);

create index idx_wip_cap_denials_project ON wip_cap_denials(workspace_id, project_id);

create index idx_wip_cap_denials_workspace_occurred ON wip_cap_denials(workspace_id, occurred_at);

create index idx_workspace_members_user ON workspace_members(user_id);

CREATE INDEX `issue_comments_issue_idx` ON `issue_comments` (`issue_id`);

create index issue_links_source_idx ON issue_links(source_issue_id);

create index issue_links_target_idx ON issue_links(target_issue_id);

CREATE INDEX `issues_assignee_idx` ON `issues` (`assignee_id`);

CREATE INDEX `issues_parent_idx` ON `issues` (`parent_id`);

CREATE INDEX `issues_project_idx` ON `issues` (`project_id`);

CREATE UNIQUE INDEX `issues_project_number_unique` ON `issues` (`project_id`, `number`);

CREATE INDEX `issues_status_idx` ON `issues` (`status`);

create index issues_workspace_category_created_idx ON issues (workspace_id, status_category, created_at DESC);

CREATE INDEX `issues_workspace_status_idx` ON `issues` (`workspace_id`,`status`);

CREATE INDEX `projects_workspace_idx` ON `projects` (`workspace_id`);

create index sprints_workspace_project_idx ON sprints (workspace_id, project_id);

CREATE INDEX `task_statuses_workspace_idx` ON `task_statuses` (`workspace_id`);

CREATE UNIQUE INDEX `task_statuses_workspace_key_idx` ON `task_statuses` (`workspace_id`,`key`);

CREATE INDEX `task_types_workspace_idx` ON `task_types` (`workspace_id`);

CREATE UNIQUE INDEX `task_types_workspace_key_idx` ON `task_types` (`workspace_id`,`key`);

create index user_group_members_user_idx ON user_group_members (user_id);

create unique index user_groups_workspace_name_idx ON user_groups (workspace_id, name);

CREATE UNIQUE INDEX `users_email_unique` ON `users` (`email`);

CREATE UNIQUE INDEX `wiki_drafts_user_page_idx` ON `wiki_drafts` (`workspace_id`, `user_id`, `page_id`);

CREATE INDEX `wiki_links_source_page_idx` ON `wiki_links` (`source_page_id`);

CREATE INDEX `wiki_links_workspace_target_idx` ON `wiki_links` (`workspace_id`, `target_page_id`);

CREATE INDEX `wiki_notifications_user_idx` ON `wiki_notifications` (`workspace_id`, `user_id`, `created_at`);

CREATE INDEX `wiki_pages_parent_idx` ON `wiki_pages` (`parent_id`);

create index wiki_pages_project_id_idx ON wiki_pages(project_id);

CREATE INDEX `wiki_pages_trash_batch_id_idx` ON `wiki_pages` (`workspace_id`, `trash_batch_id`);

CREATE INDEX `wiki_pages_workspace_deleted_at_idx` ON `wiki_pages` (`workspace_id`, `deleted_at`);

CREATE INDEX `wiki_pages_workspace_slug_idx` ON `wiki_pages` (`workspace_id`,`slug`);

CREATE UNIQUE INDEX `wiki_pages_workspace_slug_unique_idx` ON `wiki_pages` (`workspace_id`, `slug`) WHERE `deleted_at` IS NULL;

CREATE INDEX `wiki_pages_workspace_status_idx` ON `wiki_pages` (`workspace_id`, `status`);

CREATE INDEX `wiki_pages_workspace_template_idx` ON `wiki_pages` (`workspace_id`, `is_template`);

CREATE INDEX `wiki_pages_workspace_type_idx` ON `wiki_pages` (`workspace_id`, `type`);

CREATE INDEX `wiki_redirects_page_id_idx` ON `wiki_redirects` (`page_id`);

CREATE UNIQUE INDEX `wiki_redirects_workspace_old_slug_idx` ON `wiki_redirects` (`workspace_id`, `old_slug`);

CREATE INDEX `wiki_revisions_page_idx` ON `wiki_revisions` (`page_id`);

CREATE INDEX `wiki_watchers_page_idx` ON `wiki_watchers` (`workspace_id`, `page_id`);

CREATE UNIQUE INDEX `wiki_watchers_user_page_idx` ON `wiki_watchers` (`workspace_id`, `user_id`, `page_id`);

CREATE UNIQUE INDEX `workspaces_slug_unique` ON `workspaces` (`slug`);
