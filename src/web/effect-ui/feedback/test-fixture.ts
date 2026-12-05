import { Context, Data } from 'effect'
import { HttpRouter } from 'effect/http'
import { HtmlServer } from 'effect/ui/html'

import { runTestEffect } from '#tests/run-effect.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { testEnvironment } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

import { feedbackRoutes } from './routes.ts'

export const ORIGIN = 'https://front.example'
const TEMPLATE = '<!doctype html><html><head></head><body><div id="app"><!--app-html--></div></body></html>'
export const SCOPE = 'workspace=alpha&projectId=p1'
export const UNTRUSTED_BODY = '<img src=x onerror="alert(1)"> Please improve search'
type FeedbackFixture = Readonly<{
  request: (path: string, init?: RequestInit) => Promise<Response>
  sqlite: ReturnType<typeof createTestDatabase>['sqlite']
  batchCalls: Readonly<string[]>
}>
class FeedbackFixtureLostReply extends Data.TaggedError('FeedbackFixtureLostReply')<{ message: string }> {}

const cleanup = new Set<() => Promise<void>>()

export const fixture = (role: 'owner' | 'viewer' = 'owner', reply: 'normal' | 'lost' = 'normal'): FeedbackFixture => {
  const { handler, dispose } = HttpRouter.toWebHandler(
    feedbackRoutes((page) => HtmlServer.document(TEMPLATE, page)),
    {
      disableLogger: true,
    },
  )
  const database = createTestDatabase()
  cleanup.add(async () => {
    await dispose()
    database.close()
  })
  const { sqlite, db } = database
  sqlite.exec(`
    CREATE VIRTUAL TABLE issues_fts USING fts5(issue_id UNINDEXED, workspace_id UNINDEXED, title, body);
    INSERT INTO users (id,email,name,created_at) VALUES ('u1','owner@example.test','Member',1);
    INSERT INTO workspaces (id,name,slug,created_at) VALUES ('w1','Alpha','alpha',1), ('w2','Beta','beta',1);
    INSERT INTO projects (id,workspace_id,name,key,slug,created_at,updated_at) VALUES
      ('p1','w1','Product','PROD','product',1,1), ('p2','w1','Other','OTHER','other',1,1),
      ('p3','w2','Foreign','FOREIGN','foreign',1,1);
    INSERT INTO user_groups (id,workspace_id,name,created_at) VALUES ('product-viewers','w1','Product viewers',1);
    INSERT INTO user_group_members (group_id,user_id,added_by,added_at) VALUES ('product-viewers','u1','u1',1);
    INSERT INTO group_project_grants (group_id,project_id,role) VALUES ('product-viewers','p1','viewer');
    INSERT INTO feedback_sources (id,token_hash,workspace_id,project_id,name,description,created_by,created_at) VALUES
      ('web','web-hash','w1','p1','Web widget','Product feedback','u1',1),
      ('internal','internal-hash','w1','p1','Internal tester','Internal feedback','u1',1),
      ('other','other-hash','w1','p2','Other source','Other feedback','u1',1),
      ('foreign','foreign-hash','w2','p3','Private source','Secret feedback','u1',1);
    INSERT INTO feedback (id,source_id,workspace_id,project_id,body,status,app_version,created_at) VALUES
      ('fresh','web','w1','p1','New submission','new','2.0',1),
      ('seen','web','w1','p1','Reviewed before','reviewed','1.0',1),
      ('elsewhere','internal','w1','p1','Elsewhere','new','1.0',1);
  `)
  sqlite.prepare("INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('w1','u1',?,1)").run(role)
  sqlite.prepare("UPDATE feedback SET body = ? WHERE id = 'fresh'").run(UNTRUSTED_BODY)
  const env = testEnvironment(db, 'owner@example.test', { AUTO_JOIN_ROLE: 'none' })
  const batchCalls: string[] = []
  const core = env.CORE
  const environment = {
    ...env,
    CORE: {
      ...core,
      webBulkReviewFeedback: async (...input: Parameters<typeof core.webBulkReviewFeedback>): Promise<string> => {
        batchCalls.push('webBulkReviewFeedback')
        const result = await core.webBulkReviewFeedback(...input)
        if (reply === 'lost') {
          throw new FeedbackFixtureLostReply({ message: 'fixture: reply lost after commit' })
        }
        return result
      },
    },
  }
  const request = async (path: string, init?: RequestInit): Promise<Response> => {
    const input = new Request(`${ORIGIN}${path}`, init)
    const services = await runTestEffect(makeRequestServices(input, environment))
    return handler(input, Context.make(RequestServices, services))
  }
  return { request, sqlite, batchCalls }
}

export const parseHtml = async (response: Response): Promise<Document> =>
  new DOMParser().parseFromString(await response.text(), 'text/html')

export const closeFixtures = async (): Promise<void> => {
  await Promise.all(Array.from(cleanup, async (close) => close()))
  cleanup.clear()
}
