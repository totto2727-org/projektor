import { Iterable } from 'effect'
import { afterEach } from 'vite-plus/test'

import { createTestDatabase } from './database.ts'

const databases: ReturnType<typeof createTestDatabase>[] = []
afterEach(() => {
  Iterable.forEach(databases, (database) => {
    database.close()
  })
  databases.length = 0
})

/**
 * Shared page/action fixtures execute every read against the fully migrated real schema.
 *
 * @returns {ReturnType<typeof featureDatabase>} The migrated test database seeded with planning entities and registered for teardown.
 */
export const featureDatabase = function featureDatabase(): ReturnType<typeof createTestDatabase> {
  const database = createTestDatabase()
  databases.push(database)
  database.sqlite.exec(`
		INSERT INTO users (id,email,name,created_at) VALUES ('u1','owner@example.test','Owner',1);
		INSERT INTO workspaces (id,name,slug,created_at) VALUES ('w1','Alpha','alpha',1), ('w2','Beta','beta',1);
		INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('w1','u1','owner',1);
		INSERT INTO projects (id,workspace_id,name,key,slug,created_at,updated_at) VALUES
			('p1','w1','Project','PROJ','project',1,1), ('other','w1','Other','OTHER','other',1,1),
			('foreign','w2','Foreign','FOREIGN','foreign',1,1);
		INSERT INTO sprints (id,workspace_id,project_id,name,status,created_at,updated_at) VALUES
			('s1','w1','p1','Sprint','planned',1,1), ('s2','w1','p1','Next sprint','planned',2,2),
			('foreign-sprint','w2','foreign','Private sprint','planned',1,1);
    CREATE VIRTUAL TABLE issues_fts USING fts5(issue_id UNINDEXED, workspace_id UNINDEXED, title, body);
    CREATE VIRTUAL TABLE wiki_fts USING fts5(page_id UNINDEXED, workspace_id UNINDEXED, title, content, tags);
	`)
  return database
}

export const planningIds = {
  project: '00000000-0000-4000-8000-000000000001',
  source: '00000000-0000-4000-8000-000000000002',
  target: '00000000-0000-4000-8000-000000000003',
}

/**
 * Native action test boundary uses the browser's actual submitted fields.
 *
 * @param {Record<string, string | number>} values The named form field values a browser would submit.
 * @returns {FormData} The form with numeric values converted to strings.
 */
export const formData = function formData(values: Record<string, string | number>): FormData {
  const data = new FormData()
  Iterable.forEach(Object.entries(values), ([name, value]) => {
    data.set(name, String(value))
  })
  return data
}
