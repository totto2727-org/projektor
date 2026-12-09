import type { Mock } from '@effect/vitest'
import { vi } from '@effect/vitest'
import type { Types } from 'effect'
import { Effect, Predicate } from 'effect'

import { resetProvisioningCacheForTests } from '#commands/provisioning.ts'
import { resetAuthCachesForTests } from '#services/authentication.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { inMemoryKV, inMemoryR2, testEnvironment } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

import { project, scope, secondProject, workspace } from './fixtures.ts'

interface IssueSeed {
  id: string
  number?: number
  projectId?: string
  workspaceId?: string
  title?: string
  body?: string
  assigneeId?: string | null
  parentId?: string | null
  typeId?: string | null
  createdAt?: number
  statusId?: string
  priority?: string
  completedAt?: number | null
  updatedAt?: number
}
interface IssueDataFixture {
  db: ReturnType<typeof createTestDatabase>['db']
  sqlite: ReturnType<typeof createTestDatabase>['sqlite']
  close: () => void
  env: ReturnType<typeof testEnvironment>
  insertIssue: (values: Types.Simplify<IssueSeed>) => void
  services: () => ReturnType<typeof makeRequestServices>
  run: <A, E>(operation: Effect.Effect<A, E, RequestServices>) => Promise<A>
  invalidated: Mock
}

export const issueActionResources = (
  db: D1Database,
): { environment: () => ReturnType<typeof testEnvironment>; r2: R2Bucket } => {
  const kv = inMemoryKV()
  const r2 = inMemoryR2()
  return { environment: () => testEnvironment(db, 'user@example.test', { KV: kv, R2: r2 }), r2 }
}

const DEFAULT_ISSUE_NUMBER = 1
const DEFAULT_ISSUE_TIMESTAMP = 1

const createIssueSeeder =
  (sqlite: IssueDataFixture['sqlite']): IssueDataFixture['insertIssue'] =>
  (values: Types.Simplify<IssueSeed>): void => {
    const workspaceId = values.workspaceId ?? workspace.id
    const title = values.title ?? 'Original issue'
    const body = values.body ?? '**Original description**'
    const { assigneeId, parentId, typeId, completedAt } = values
    const statusId = workspaceId === workspace.id ? (values.statusId ?? 'todo') : undefined
    sqlite
      .prepare(
        `INSERT INTO issues (id,workspace_id,project_id,number,title,body,status,priority,assignee_id,parent_id,type_id,status_id,status_category,created_by_id,created_at,updated_at,completed_at,labels)
         VALUES (:id,:workspaceId,:projectId,:number,:title,:body,'todo',:priority,:assigneeId,:parentId,:typeId,:statusId,'todo','user-a',:createdAt,:updatedAt,:completedAt,'[]')`,
      )
      .run({
        id: values.id,
        workspaceId,
        projectId: values.projectId ?? project.id,
        number: values.number ?? DEFAULT_ISSUE_NUMBER,
        title,
        body,
        priority: values.priority ?? 'medium',
        // SQLite treats unbound parameters as SQL NULL.
        ...(Predicate.isNotNullish(assigneeId) ? { assigneeId } : undefined),
        ...(Predicate.isNotNullish(parentId) ? { parentId } : undefined),
        ...(Predicate.isNotNullish(typeId) ? { typeId } : undefined),
        ...(Predicate.isNotNullish(statusId) ? { statusId } : undefined),
        createdAt: values.createdAt ?? DEFAULT_ISSUE_TIMESTAMP,
        updatedAt: values.updatedAt ?? DEFAULT_ISSUE_TIMESTAMP,
        ...(Predicate.isNotNullish(completedAt) ? { completedAt } : undefined),
      })
    sqlite
      .prepare('INSERT INTO issues_fts (issue_id,workspace_id,title,body) VALUES (?,?,?,?)')
      .run(values.id, workspaceId, title, body)
  }

/**
 * Actual migrated relational database and native SQLite FTS5, never a HTTP-shaped read fake.
 *
 * @returns {ReturnType<typeof issueDataFixture>} The migrated database, issue seed helper, native request services, and invalidation log.
 */
export const issueDataFixture = function issueDataFixture(): Types.Simplify<IssueDataFixture> {
  resetAuthCachesForTests()
  resetProvisioningCacheForTests()
  const database = createTestDatabase()
  const { db, sqlite } = database
  sqlite.exec(`
		INSERT INTO users (id,email,name,created_at) VALUES ('user-a','user@example.test','User',1);
		INSERT INTO workspaces (id,name,slug,created_at) VALUES ('workspace-a','Workspace','workspace',1), ('workspace-b','Other','other',1);
		INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('workspace-a','user-a','member',1), ('workspace-b','user-a','member',1);
		INSERT INTO projects (id,workspace_id,name,key,slug,created_at,updated_at) VALUES
			('project-a','workspace-a','Project A','A','a',1,1), ('project-b','workspace-a','Project B','B','b',1,1),
			('hidden-project','workspace-a','Hidden project','H','hidden',1,1), ('other-project','workspace-b','Other project','O','other',1,1);
		INSERT INTO user_groups (id,workspace_id,name,created_at) VALUES ('group-a','workspace-a','Members',1), ('group-b','workspace-b','Others',1);
		INSERT INTO user_group_members (group_id,user_id,added_by,added_at) VALUES ('group-a','user-a','user-a',1), ('group-b','user-a','user-a',1);
		INSERT INTO group_project_grants (group_id,project_id,role) VALUES ('group-a','project-a','member'), ('group-a','project-b','member'), ('group-b','other-project','member');
		INSERT INTO task_statuses (id,workspace_id,key,name,category,position,is_default) VALUES ('todo','workspace-a','todo','Todo','todo',0,1), ('done','workspace-a','done','Done','done',1,0);
		INSERT INTO task_types (id,workspace_id,key,name,position,is_default) VALUES ('epic-type','workspace-a','epic','Epic',0,0), ('task-type','workspace-a','task','Task',1,1);
		INSERT INTO custom_field_definitions (id,workspace_id,key,label,type,created_at) VALUES ('points','workspace-a','story_points','Story points','number',1);
		CREATE VIRTUAL TABLE issues_fts USING fts5(issue_id UNINDEXED, workspace_id UNINDEXED, title, body);
		CREATE VIRTUAL TABLE wiki_fts USING fts5(page_id UNINDEXED, workspace_id UNINDEXED, title, content, tags);
	`)
  const insertIssue = createIssueSeeder(sqlite)
  insertIssue({ assigneeId: scope.user.id, id: 'issue-a' })
  insertIssue({
    createdAt: 2,
    id: 'issue-b',
    projectId: secondProject.id,
    title: 'Second project issue',
  })
  insertIssue({
    createdAt: 3,
    id: 'hidden-issue',
    projectId: 'hidden-project',
    title: 'Hidden secret',
  })
  insertIssue({
    assigneeId: scope.user.id,
    createdAt: 4,
    id: 'other-issue',
    projectId: 'other-project',
    title: 'Other membership issue',
    workspaceId: 'workspace-b',
  })
  sqlite.exec(`
		INSERT INTO custom_field_values (issue_id,field_id,value) VALUES ('issue-a','points','3');
		INSERT INTO issue_comments (id,issue_id,author_id,body,created_at,updated_at) VALUES ('comment-a','issue-a','user-a','Existing comment',1,1);
		INSERT INTO attachments (id,workspace_id,kind,r2_key,filename,content_type,size,url,entity_type,entity_id,created_by_id,created_at) VALUES ('file-a','workspace-a','url','','Reference','text/uri-list',0,'https://example.test/reference','issue','issue-a','user-a',1);
		INSERT INTO wiki_pages (id,workspace_id,slug,title,content,project_id,created_by_id,updated_by_id,created_at,updated_at) VALUES
			('wiki-a','workspace-a','guide','Visible guide','Guide content','project-a','user-a','user-a',1,1),
			('wiki-hidden','workspace-a','secret','Hidden guide','Guide content','hidden-project','user-a','user-a',1,1),
			('wiki-global','workspace-a','workspace-guide','Workspace guide','Guide content',NULL,'user-a','user-a',1,1);
		INSERT INTO wiki_fts (page_id,workspace_id,title,content,tags) SELECT id,workspace_id,title,content,'[]' FROM wiki_pages;
	`)
  const request = new Request('https://front.test/issues?workspace=workspace')
  const invalidated = vi.fn()
  const env = testEnvironment(db, 'user@example.test')
  const services = function services(): ReturnType<IssueDataFixture['services']> {
    return makeRequestServices(request, env).pipe(
      Effect.map((native) => ({
        ...native,
        invalidate: native.invalidate.pipe(Effect.tap(() => Effect.sync(invalidated))),
      })),
    )
  }
  const run = async function run<A, E>(operation: Effect.Effect<A, E, RequestServices>): Promise<A> {
    return runTestEffect(
      Effect.gen(function* () {
        const native = yield* services()
        yield* native.scope()
        // oxlint-disable-next-line rules/no-effect-provide -- Bind the request services resolved from the fixture's browser request.
        return yield* operation.pipe(Effect.provideService(RequestServices, native))
      }),
    )
  }
  return { ...database, env, insertIssue, services, run, invalidated }
}
