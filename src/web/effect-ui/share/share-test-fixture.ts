import { Context, Effect, Iterable } from 'effect'
import { HttpRouter } from 'effect/http'
import { vi } from 'vite-plus/test'

import { defaultBrand } from '#contracts/deployment-brand.ts'
import { sha256Hex } from '#contracts/sha256.ts'
import { currentEpochSeconds, SECONDS_PER_DAY } from '#contracts/time.ts'
import { handleSharedLogoRequest } from '#core/shared-logo.ts'
import { testEnvironment } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

import { shareRoutes } from './share-routes.ts'
import type { ShareBindings } from './share-routes.ts'

class ShareRequestBindings extends Context.Service<ShareRequestBindings, { load: () => ShareBindings }>()(
  'test/ShareRequestBindings',
) {}

const FIRST_DATABASE_INDEX = 0
const SHARE_CREATED_AT = 1
const ORIGIN = 'https://projektor.example'
export const ISSUE_TOKEN = 'test-issue-capability'
export const SHARE_PATH = `/share/${ISSUE_TOKEN}`
export const LOGO_PATH = `/api/share/${ISSUE_TOKEN}/logo`
export const LOGO_KEY = 'workspace/workspace/brand/logo.png'
export const LOGO_CONTENT = 'native binary body'
const BODY = `## Details

Complete **SSR body**.

| Column | Value |
| --- | --- |
| One | Two |

<script>privateScript()</script>

[Unsafe](javascript:alert(1))

\`\`\`mermaid
graph TD; A-->B
\`\`\``
const databases: ReturnType<typeof createTestDatabase>[] = []

const baseFixture = async (
  title: string,
): Promise<
  ReturnType<typeof createTestDatabase> & {
    env: ReturnType<typeof testEnvironment>
  }
> => {
  const database = createTestDatabase()
  databases.push(database)
  database.sqlite.exec(`
    INSERT INTO workspaces (id,name,slug,created_at) VALUES ('workspace','Acme','acme',1);
    INSERT INTO users (id,email,name,created_at) VALUES ('user','alice@example.test','Alice',1);
    INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('workspace','user','owner',1);
    INSERT INTO projects (id,workspace_id,name,key,slug,created_at,updated_at) VALUES ('project','workspace','Demo','DEMO','demo',1,1);
    INSERT INTO task_statuses (id,workspace_id,key,name,category) VALUES ('status','workspace','started','In progress','in_progress');
    INSERT INTO issues (id,workspace_id,project_id,number,title,body,status_id,priority,assignee_id,created_by_id,created_at,updated_at) VALUES ('issue','workspace','project',1,'','','status','high','user','user',1700000000,1);
    INSERT INTO custom_field_definitions (id,workspace_id,key,label,type,created_at,is_internal) VALUES ('env','workspace','env','Environment','text',1,0),('secret','workspace','secret','Internal secret','text',1,1);
    INSERT INTO custom_field_values (issue_id,field_id,value) VALUES ('issue','env','Production'),('issue','secret','Private value');
  `)
  database.sqlite.prepare("UPDATE issues SET title = ?, body = ? WHERE id = 'issue'").run(title, BODY)
  database.sqlite.prepare("UPDATE workspaces SET brand = ? WHERE id = 'workspace'").run(
    JSON.stringify({
      displayName: 'Acme',
      accent: '#123456',
      onAccent: '#ffffff',
      fontFamily: 'serif',
      fontUrl: 'https://example.test/fonts.css',
      logoR2Key: LOGO_KEY,
    }),
  )
  const hash = await sha256Hex(ISSUE_TOKEN)
  database.sqlite
    .prepare(
      'INSERT INTO share_tokens (id,issue_id,workspace_id,created_by,expires_at,created_at) VALUES (?,?,?,?,?,?)',
    )
    .run(hash, 'issue', 'workspace', 'user', currentEpochSeconds() + SECONDS_PER_DAY, SHARE_CREATED_AT)
  return { ...database, env: testEnvironment(database.db) }
}

interface Fixture extends Awaited<ReturnType<typeof baseFixture>> {
  core: Awaited<ReturnType<typeof baseFixture>>['env']['CORE']
  request: (path?: string, init?: RequestInit) => Promise<Response>
}

export const shareHarness = (): {
  dispose: () => Promise<void>
  request: (resolve: () => ShareBindings, path?: string, init?: RequestInit) => Promise<Response>
} => {
  const { dispose, handler } = HttpRouter.toWebHandler(
    shareRoutes(Effect.map(ShareRequestBindings, ({ load }) => load())),
    { disableLogger: true },
  )
  const request = async (resolve: () => ShareBindings, path = SHARE_PATH, init?: RequestInit): Promise<Response> =>
    handler(new Request(`${ORIGIN}${path}`, init), Context.make(ShareRequestBindings, { load: resolve }))
  return { dispose, request }
}

export const fixture = async (harness: ReturnType<typeof shareHarness>, title = 'Public issue'): Promise<Fixture> => {
  const storage = await baseFixture(title)
  const { env } = storage
  await env.R2.put(LOGO_KEY, LOGO_CONTENT, { httpMetadata: { contentType: 'image/png' } })
  const core = {
    ...env.CORE,
    fetch: vi.fn<ShareBindings['core']['fetch']>(
      async (request) => (await handleSharedLogoRequest(request, env)) ?? Response.error(),
    ),
  }
  const request = async (path?: string, init?: RequestInit): Promise<Response> =>
    harness.request(() => ({ core, brand: defaultBrand }), path, init)
  return { ...storage, core, request }
}

export const parsePage = async (response: Response): Promise<Document> =>
  new DOMParser().parseFromString(await response.text(), 'text/html')

export const closeShareDatabases = (): void => {
  Iterable.forEach(databases.splice(FIRST_DATABASE_INDEX), (database) => {
    database.close()
  })
}
