import { assert, expect } from '@effect/vitest'
import { Predicate, Schema, String } from 'effect'

import { ApiResults } from '#contracts/api-results.ts'
import { HTTP_CREATED, HTTP_OK } from '#contracts/http-status.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { seedUser, seedFixture, authHeaders, seedMember, seedToken } from './helpers.ts'
import { requestOptionsWithBody } from './native-fetch.ts'
import { readNativeJson, IdAndSlugResponse } from './response-json.ts'
import { resetRateLimitAndFetch } from './wiki-api-fixture.ts'

const emailSuffixLength = 8

/*
 * PROJ-869: wraps a D1Database so every row a `.all()`/`.first()`/`.raw()` call resolves
 * with is pushed into `captured` — used to inspect what actually came back over the D1
 * binding from a service call, since a service's return value (here, WikiChangeEvent)
 * can hide a regression that already happened one layer down (the full row read out of
 * D1). drizzle-orm's D1 driver uses `.raw()` (not `.all()`) whenever a query selects a
 * custom field shape — which is exactly what listWikiChanges' select does — so all three
 * read methods need to be captured, not just `.all()`.
 */
export const wrapD1CapturingReads = function wrapD1CapturingReads(db: D1Database, captured: unknown[]): D1Database {
  const READ_METHODS = new Set(['all', 'first', 'raw'])
  return new Proxy(db, {
    get(dbTarget, dbProp, dbReceiver): unknown {
      if (dbProp === 'prepare') {
        return (sql: string) => {
          const stmt = Reflect.get(dbTarget, 'prepare', dbReceiver).call(dbTarget, sql)
          return new Proxy(stmt, {
            get(stmtTarget, stmtProp, stmtReceiver): unknown {
              if (stmtProp === 'bind') {
                return (...args: unknown[]) => {
                  const bound = Reflect.get(stmtTarget, 'bind', stmtReceiver).call(stmtTarget, ...args)
                  return new Proxy(bound, {
                    get(boundTarget, boundProp, boundReceiver): unknown {
                      const orig: unknown = Reflect.get(boundTarget, boundProp, boundReceiver)
                      if (!Predicate.isFunction(orig)) {
                        return orig
                      }
                      if (Predicate.isString(boundProp) && READ_METHODS.has(boundProp)) {
                        return async (...queryArgs: unknown[]) => {
                          const result: unknown = await orig.apply(boundTarget, queryArgs)
                          if (boundProp === 'all') {
                            if (!Predicate.hasProperty(result, 'results')) {
                              assert.fail('D1 all response requires results')
                            }
                            captured.push(result.results)
                          } else {
                            captured.push(result)
                          }
                          return result
                        }
                      }
                      return orig.bind(boundTarget)
                    },
                  })
                }
              }
              const orig: unknown = Reflect.get(stmtTarget, stmtProp, stmtReceiver)
              return Predicate.isFunction(orig) ? orig.bind(stmtTarget) : orig
            },
          })
        }
      }
      const orig: unknown = Reflect.get(dbTarget, dbProp, dbReceiver)
      return Predicate.isFunction(orig) ? orig.bind(dbTarget) : orig
    },
  })
}

export const WikiChangeItem = Schema.Struct({ action: Schema.String, pageId: Schema.String })

type WikiWatcherScenario = Readonly<{
  createPage: (
    pageSlug: string,
    title: string,
    content?: string | { content: string; parentId: string },
  ) => Promise<{ id: string; slug: string }>
  notifications: (watcherToken: string, query?: string) => Promise<typeof ApiResults.apiListWikiNotifications.Type>
  seedWatcher: (role?: string) => Promise<Readonly<{ token: string; user: Awaited<ReturnType<typeof seedUser>> }>>
  slug: string
  token: string
  userId: string
  workspaceId: string
}>

export const seedWikiWatcherScenario = async function seedWikiWatcherScenario(): Promise<WikiWatcherScenario> {
  /*
   * Admin: several tests (cascade delete, delta-delete) delete workspace-level
   * pages, which requireWikiDelete restricts to admin/owner.
   */
  const fixture = await seedFixture({ role: 'admin' })
  const { token } = fixture
  const userId = fixture.user.id
  const { slug } = fixture.workspace
  const workspaceId = fixture.workspace.id

  const createPage = async function createPage(
    pageSlug: string,
    title: string,
    content: string | { content: string; parentId: string } = '',
  ): Promise<{ id: string; slug: string }> {
    const pageContent = Predicate.isString(content) ? { content } : content
    const res = await resetRateLimitAndFetch(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(token, slug),
        JSON.stringify({ ...pageContent, slug: pageSlug, title }),
      ),
    )
    expect(res.status).toBe(HTTP_CREATED)
    return readNativeJson(res, IdAndSlugResponse)
  }

  const seedWatcher = async function seedWatcher(role = 'member'): ReturnType<WikiWatcherScenario['seedWatcher']> {
    const uuid = await runTestEffect(fixtureUuid)
    const user = await seedUser(`watcher-${String.takeLeft(uuid, emailSuffixLength)}@example.com`)
    await seedMember(workspaceId, user.id, role)
    const watcherToken = await seedToken(workspaceId, user.id)
    return { user, token: watcherToken }
  }

  const notifications = async function notifications(
    watcherToken: string,
    query = '',
  ): ReturnType<WikiWatcherScenario['notifications']> {
    const res = await resetRateLimitAndFetch(`http://localhost/api/wiki/notifications${query}`, {
      headers: authHeaders(watcherToken, slug),
    })
    expect(res.status).toBe(HTTP_OK)
    return readNativeJson(res, ApiResults.apiListWikiNotifications)
  }

  return { createPage, notifications, seedWatcher, slug, token, userId, workspaceId }
}
