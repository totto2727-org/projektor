import { afterEach, assert, describe, expect, test, vi } from '@effect/vitest'
import { Predicate, Schema } from 'effect'

import { ConflictError } from '#commands/errors.ts'
import type { ServiceCtx } from '#commands/types.ts'
import { readWikiPage } from '#commands/wiki-page-read.ts'
import { createWikiPage, listWikiRevisions, patchWikiPage, updateWikiPage } from '#commands/wiki.ts'
import { wikiRevisionAt } from '#contracts/inputs/wiki.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedFixture } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
/*
 * PROJ-809 / PROJ-810: wiki reads carry their revision pointer, and every content
 * write is guarded so a concurrent write can't be silently reverted.
 */
import { readNativeJson } from './response-json.ts'

interface WikiFixture {
  ctx: ServiceCtx
  slug: string
  token: string
  wsSlug: string
}
const seedPage = async function seedPage(): Promise<WikiFixture> {
  const { workspace, user, token } = await seedFixture({ role: 'owner' })
  const ctx: ServiceCtx = {
    db: env.DB,
    kv: env.KV,
    r2: env.R2,
    workspaceId: workspace.id,
    userId: user.id,
    role: 'owner',
  }
  const created = (await runTestEffect(createWikiPage(ctx, { title: 'Doc', content: 'v0' }))) as { slug: string }
  return { ctx, slug: created.slug, token, wsSlug: workspace.slug }
}

const setup = async function setup(): Promise<WikiFixture> {
  const fixture = await seedPage()
  await runTestEffect(updateWikiPage(fixture.ctx, fixture.slug, { content: 'v1' }))
  return fixture
}

/*
 * Run `concurrent` just before the next db.batch — i.e. after the service has read the
 * page but before its write lands, which is exactly the race window.
 */
const interleaveBeforeNextBatch = function interleaveBeforeNextBatch(
  times: number,
  concurrent: (attempt: number) => Promise<void>,
): void {
  const orig = env.DB.batch.bind(env.DB)
  const batch = vi.spyOn(env.DB, 'batch').mockImplementation(async (stmts) => {
    const attempt = batch.mock.calls.length
    if (attempt <= times) {
      await concurrent(attempt)
    }
    return orig(stmts)
  })
}

const contentOf = async function contentOf(ctx: ServiceCtx, slug: string): Promise<string> {
  const { content } = await runTestEffect(readWikiPage(ctx, slug))
  return content
}

describe('covers PROJ-809: get_wiki_page returns the revision it read', () => {
  afterEach(() => vi.restoreAllMocks())

  test('omitted, no-revision, matching and stale revision preconditions preserve writes', async () => {
    const { ctx, slug } = await seedPage()
    const initial = await runTestEffect(readWikiPage(ctx, slug))

    expect(initial.revisionId).toBeUndefined()

    const initialBase = wikiRevisionAt(initial.revisionId)
    await runTestEffect(updateWikiPage(ctx, slug, { content: 'without precondition' }))

    await expect(
      runTestEffect(
        updateWikiPage(ctx, slug, {
          content: 'requires no revision',
          baseRevision: initialBase,
        }),
      ),
    ).rejects.toBeInstanceOf(ConflictError)

    const current = await runTestEffect(readWikiPage(ctx, slug))
    assert(Predicate.isString(current.revisionId))
    const currentBase = wikiRevisionAt(current.revisionId)

    await expect(
      runTestEffect(updateWikiPage(ctx, slug, { content: 'matched', baseRevision: currentBase })),
    ).resolves.toBeDefined()
    await expect(
      runTestEffect(updateWikiPage(ctx, slug, { content: 'stale', baseRevision: currentBase })),
    ).rejects.toBeInstanceOf(ConflictError)
    await expect(contentOf(ctx, slug)).resolves.toBe('matched')
  })

  test('rejects stale first edits and moves a revised page with its current revision', async () => {
    const { ctx } = await setup()
    const parent = (await runTestEffect(createWikiPage(ctx, { title: 'Move parent', content: '' }))) as { id: string }
    const child = (await runTestEffect(createWikiPage(ctx, { title: 'Move child', content: 'initial' }))) as {
      slug: string
    }
    const initial = await runTestEffect(readWikiPage(ctx, child.slug))

    expect(initial.revisionId).toBeUndefined()

    const initialBase = wikiRevisionAt(initial.revisionId)
    await runTestEffect(updateWikiPage(ctx, child.slug, { content: 'first', baseRevision: initialBase }))

    await expect(
      runTestEffect(updateWikiPage(ctx, child.slug, { content: 'stale', baseRevision: initialBase })),
    ).rejects.toBeInstanceOf(ConflictError)

    const revised = await runTestEffect(readWikiPage(ctx, child.slug))
    assert(Predicate.isString(revised.revisionId))
    await runTestEffect(
      updateWikiPage(ctx, child.slug, {
        parent: { kind: 'page', parentId: parent.id },
        baseRevision: wikiRevisionAt(revised.revisionId),
      }),
    )
    const moved = await runTestEffect(readWikiPage(ctx, child.slug))

    expect(moved.parent_id).toBe(parent.id)
    expect(moved.content).toBe('first')
  })

  test("a stale reader using the GET's revisionId gets a 409, not a silent overwrite", async () => {
    const { ctx, slug } = await setup()
    const readByA = await runTestEffect(readWikiPage(ctx, slug))

    expect(readByA.revisionId).toSatisfy(Predicate.isString)

    const baseRevision = wikiRevisionAt(readByA.revisionId)

    await runTestEffect(updateWikiPage(ctx, slug, { content: "B's edit", baseRevision }))

    // The old way: A fetches the revision list AFTER B's save and gets B's pointer.
    const listed = (await runTestEffect(listWikiRevisions(ctx, slug))) as { id: string }[]

    expect(listed[0].id).not.toBe(readByA.revisionId)

    await expect(
      runTestEffect(updateWikiPage(ctx, slug, { content: "A's stale copy", baseRevision })),
    ).rejects.toBeInstanceOf(ConflictError)
    await expect(contentOf(ctx, slug)).resolves.toBe("B's edit")
  })

  test('covers REST GET carries revisionId in the body and as the ETag', async () => {
    const { slug, token, wsSlug } = await setup()
    const res = await fetchNativeApi(`http://localhost/api/wiki/${slug}`, {
      headers: authHeaders(token, wsSlug),
    })

    expect(res.status).toBe(200)

    const body = await readNativeJson(res, Schema.Struct({ revisionId: Schema.String }))

    expect(res.headers.get('ETag')).toBe(`"${body.revisionId}"`)
  })
})

describe('covers PROJ-810: guarded writes', () => {
  afterEach(() => vi.restoreAllMocks())

  test('update_wiki_page without a base: a write landing between read and write → 409', async () => {
    const { ctx, slug } = await setup()
    interleaveBeforeNextBatch(1, async () => {
      await env.DB.prepare("UPDATE wiki_pages SET content = 'concurrent' WHERE slug = ?").bind(slug).run()
    })

    await expect(runTestEffect(updateWikiPage(ctx, slug, { content: 'mine' }))).rejects.toBeInstanceOf(ConflictError)
    await expect(contentOf(ctx, slug)).resolves.toBe('concurrent')
  })

  test("set_frontmatter racing an update: the update isn't reverted", async () => {
    const { ctx, slug } = await setup()
    const { revisionId } = await runTestEffect(readWikiPage(ctx, slug))
    interleaveBeforeNextBatch(1, async () => {
      await env.DB.prepare("UPDATE wiki_pages SET content = 'concurrent body' WHERE slug = ?").bind(slug).run()
    })
    await runTestEffect(
      patchWikiPage(ctx, slug, {
        op: 'set_frontmatter',
        values: { status: 'draft' },
        baseRevision: wikiRevisionAt(revisionId),
      }),
    )
    const content = await contentOf(ctx, slug)

    expect(content).toContain('concurrent body')
    expect(content).toContain('status: draft')
  })

  test('append_to_page retries and both writes survive', async () => {
    const { ctx, slug } = await setup()
    const { revisionId } = await runTestEffect(readWikiPage(ctx, slug))
    interleaveBeforeNextBatch(1, async () => {
      await env.DB.prepare("UPDATE wiki_pages SET content = 'v1\nfrom B' WHERE slug = ?").bind(slug).run()
    })
    await runTestEffect(
      patchWikiPage(ctx, slug, { op: 'append_to_page', text: 'from A', baseRevision: wikiRevisionAt(revisionId) }),
    )
    const content = await contentOf(ctx, slug)

    expect(content).toContain('from B')
    expect(content).toContain('from A')
  })

  test('append gives up with a 409 after bounded retries', async () => {
    const { ctx, slug } = await setup()
    const { revisionId } = await runTestEffect(readWikiPage(ctx, slug))
    const revisions: number[] = []
    interleaveBeforeNextBatch(10, async (revisionIndex) => {
      revisions.push(revisionIndex)
      await env.DB.prepare('UPDATE wiki_pages SET content = ? WHERE slug = ?')
        .bind(`churn ${revisionIndex}`, slug)
        .run()
    })
    const baseRevision = wikiRevisionAt(revisionId)

    await expect(
      runTestEffect(patchWikiPage(ctx, slug, { op: 'append_to_page', text: 'x', baseRevision })),
    ).rejects.toBeInstanceOf(ConflictError)
    expect(revisions).toStrictEqual([1, 2, 3])
  })
})

describe('covers PROJ-919: metadata-only writes are guarded too', () => {
  afterEach(() => vi.restoreAllMocks())

  test('two interleaved title-only updates → one 409, the first title survives', async () => {
    const { ctx, slug } = await setup()
    interleaveBeforeNextBatch(1, async () => {
      await runTestEffect(updateWikiPage(ctx, slug, { title: "B's title" }))
    })

    await expect(runTestEffect(updateWikiPage(ctx, slug, { title: "A's title" }))).rejects.toBeInstanceOf(ConflictError)

    const { title } = await runTestEffect(readWikiPage(ctx, slug))

    expect(title).toBe("B's title")
  })

  test("a move racing a rename → 409 for the move; the rename isn't reverted", async () => {
    const { ctx, slug } = await setup()
    const parent = (await runTestEffect(createWikiPage(ctx, { title: 'Parent', content: 'p' }))) as {
      id: string
    }
    interleaveBeforeNextBatch(1, async () => {
      await runTestEffect(updateWikiPage(ctx, slug, { title: 'Renamed' }))
    })

    await expect(
      runTestEffect(updateWikiPage(ctx, slug, { parent: { kind: 'page', parentId: parent.id } })),
    ).rejects.toBeInstanceOf(ConflictError)

    const page = await runTestEffect(readWikiPage(ctx, slug))

    expect(page.title).toBe('Renamed')
    expect(page.parent_id).toBeUndefined()
  })

  test('a content write racing a title-only write → 409 instead of reverting the title', async () => {
    const { ctx, slug } = await setup()
    interleaveBeforeNextBatch(1, async () => {
      await runTestEffect(updateWikiPage(ctx, slug, { title: 'Concurrent title' }))
    })

    await expect(runTestEffect(updateWikiPage(ctx, slug, { title: 'Doc', content: 'mine' }))).rejects.toBeInstanceOf(
      ConflictError,
    )

    const page = await runTestEffect(readWikiPage(ctx, slug))

    expect(page.title).toBe('Concurrent title')
    expect(page.content).toBe('v1')
  })

  test('sequential metadata-only updates with no race still succeed', async () => {
    const { ctx, slug } = await setup()
    await runTestEffect(updateWikiPage(ctx, slug, { title: 'One' }))
    await runTestEffect(updateWikiPage(ctx, slug, { title: 'Two' }))
    const { title } = await runTestEffect(readWikiPage(ctx, slug))

    expect(title).toBe('Two')
  })

  test('every write bumps the page version', async () => {
    const { ctx, slug } = await setup()
    const { id } = await runTestEffect(readWikiPage(ctx, slug))
    const versionOf = async (): Promise<number> => {
      const row = await env.DB.prepare('SELECT version FROM wiki_pages WHERE id = ?')
        .bind(id)
        .first<{ version: number }>()
      const version = row?.version
      assert(Predicate.isNumber(version))
      return version
    }
    const before = await versionOf()
    await runTestEffect(updateWikiPage(ctx, slug, { title: 'Bumped' }))

    await expect(versionOf()).resolves.toBe(before + 1)

    const { revisionId } = await runTestEffect(readWikiPage(ctx, slug))
    await runTestEffect(
      patchWikiPage(ctx, slug, { op: 'append_to_page', text: 'more', baseRevision: wikiRevisionAt(revisionId) }),
    )

    await expect(versionOf()).resolves.toBe(before + 2)
  })
})
