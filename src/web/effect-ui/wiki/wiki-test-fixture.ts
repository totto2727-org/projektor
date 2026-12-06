import { assert } from '@effect/vitest'
import { Context, Layer, Predicate } from 'effect'
import { HttpRouter } from 'effect/http'
import { HtmlServer } from 'effect/ui/html'

import { limitStructuredHttpBody } from '#contracts/structured-body-budget.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { attachmentRoutes } from '@/effect-ui/attachments/routes.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { testEnvironment } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

import { wikiRoutes } from './wiki-routes.ts'

export const ORIGIN = 'https://app.test'
const TEMPLATE = '<!doctype html><html><head></head><body><!--app-html--></body></html>'

type Database = ReturnType<typeof createTestDatabase>
type WikiRequest = (path: string, init?: RequestInit) => Promise<Response>
interface Fixture {
  db: Database
  request: WikiRequest
  requestAs: (email: string) => WikiRequest
}

export const makeWikiFixture = (): {
  closeDatabases: () => void
  dispose: () => Promise<void>
  fixture: (email?: string) => Fixture
} => {
  const { dispose, handler } = HttpRouter.toWebHandler(
    Layer.merge(
      wikiRoutes((page) => HtmlServer.document(TEMPLATE, page)),
      attachmentRoutes(),
    ),
    { disableLogger: true, middleware: limitStructuredHttpBody },
  )
  const databases = new Set<Database>()
  const fixture = (email = 'alice@example.test'): Fixture => {
    const db = createTestDatabase()
    databases.add(db)
    db.sqlite.exec(`
      INSERT INTO workspaces (id,name,slug,created_at) VALUES ('workspace','Team','team',1);
      INSERT INTO users (id,email,name,created_at) VALUES ('user','alice@example.test','Alice',1);
      INSERT INTO users (id,email,name,created_at) VALUES ('other-user','other@example.test','Other',1);
      INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('workspace','user','member',1);
      INSERT INTO projects (id,workspace_id,name,key,slug,created_at,updated_at) VALUES
        ('hidden','workspace','Hidden','HIDE','hidden',1,1);
      INSERT INTO wiki_pages (id,workspace_id,slug,title,content,created_by_id,updated_by_id,created_at,updated_at,tags) VALUES
        ('page','workspace','guide','Guide','## Hello\n\n**Server** <script>alert(1)</script>','user','user',1,1,'[]');
      INSERT INTO wiki_pages (id,workspace_id,slug,title,content,parent_id,created_by_id,updated_by_id,created_at,updated_at,tags) VALUES
        ('child','workspace','child','Child','Child body','page','user','user',1,1,'[]');
      INSERT INTO wiki_pages (id,workspace_id,slug,title,content,project_id,created_by_id,updated_by_id,created_at,updated_at,tags) VALUES
        ('hidden-page','workspace','hidden-guide','Hidden','Sensitive','hidden','user','user',1,1,'[]');
      INSERT INTO wiki_revisions (id,page_id,content,author_id,created_at) VALUES ('rev','page','Initial','user',1);
      INSERT INTO wiki_revisions (id,page_id,content,author_id,created_at) VALUES ('child-rev','child','Private child revision','user',1);
      INSERT INTO wiki_revisions (id,page_id,content,author_id,created_at) VALUES ('hidden-rev','hidden-page','Hidden revision','user',1);
      INSERT INTO wiki_drafts (id,workspace_id,user_id,page_id,title,content,base_revision_id,updated_at) VALUES
        ('draft','workspace','user','page','My draft','Draft **content**','rev',2),
        ('other-draft','workspace','other-user','page','Private','Secret other draft','rev',2);
      CREATE VIRTUAL TABLE wiki_fts USING fts5(page_id UNINDEXED,workspace_id UNINDEXED,title,content,tags);
      INSERT INTO wiki_fts (page_id,workspace_id,title,content,tags) SELECT id,workspace_id,title,content,tags FROM wiki_pages;
    `)
    const requestAs = (requestEmail: string): WikiRequest => {
      const env = testEnvironment(db.db, requestEmail)
      return async (path, init) => {
        const incoming = new Request(`${ORIGIN}${path}`, init)
        const services = await runTestEffect(makeRequestServices(incoming, env))
        return handler(incoming, Context.make(RequestServices, services))
      }
    }
    return { db, request: requestAs(email), requestAs }
  }

  const closeDatabases = (): void => {
    databases.forEach((database) => {
      database.close()
    })
    databases.clear()
  }
  return { closeDatabases, dispose, fixture }
}

export const postForm = (body?: Record<string, string>): RequestInit => ({
  method: 'POST',
  headers: { origin: ORIGIN },
  body: new URLSearchParams(body),
})

export const editPreconditions = (
  db: Database,
  slug: string,
): {
  baseRevisionId: string
  expectedDraftRevision: string
} => {
  const page = db.sqlite
    .prepare(`
    SELECT
      (SELECT id FROM wiki_revisions WHERE page_id = p.id ORDER BY created_at DESC, rowid DESC LIMIT 1) AS published,
      (SELECT revision FROM wiki_draft_heads WHERE workspace_id = p.workspace_id AND page_id = p.id AND user_id = 'user') AS draft
    FROM wiki_pages p WHERE workspace_id = 'workspace' AND slug = ?
  `)
    .get(slug)
  assert(Predicate.isNotNullish(page))
  return {
    baseRevisionId: Predicate.isString(page.published) ? page.published : '',
    expectedDraftRevision: Predicate.isString(page.draft) ? page.draft : '',
  }
}

export const statusOf = async (response: Promise<Response>): Promise<number> => {
  const result = await response
  return result.status
}

export const responseBody = async (response: Promise<Response>): Promise<string> => {
  const result = await response
  return result.text()
}
