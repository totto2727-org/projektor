import { describe, test, expect } from '@effect/vitest'

import { env } from './fixture-api.ts'

/*
 * PROJ-483: exercises the dedup UPDATE statement from 0041_wiki_slug_unique.sql in
 * isolation. The migration itself runs before any tests seed data (test/setup.ts's
 * beforeAll), so by the time tests execute the unique index is already enforcing —
 * there is no way to get duplicate wiki_pages rows through the running app to
 * re-verify the migration end-to-end. Running the identical dedup SQL against a
 * scratch table shaped like the pre-migration wiki_pages table verifies the
 * algorithm's correctness directly instead.
 */
const withScratchTable = async function withScratchTable(fn: () => Promise<void>): Promise<void> {
  await env.DB.prepare(
    `CREATE TABLE dedup_scratch (
				id TEXT PRIMARY KEY,
				workspace_id TEXT NOT NULL,
				slug TEXT NOT NULL,
				created_at INTEGER NOT NULL
			)`,
  ).run()
  try {
    await fn()
  } finally {
    await env.DB.prepare('DROP TABLE dedup_scratch').run()
  }
}

describe('wiki slug dedup algorithm (0041_wiki_slug_unique.sql)', () => {
  const DEDUP_SQL = `WITH ranked AS (
		SELECT id, ROW_NUMBER() OVER (
			PARTITION BY workspace_id, slug ORDER BY created_at, id
		) AS rn
		FROM dedup_scratch
	)
	UPDATE dedup_scratch
	SET slug = dedup_scratch.slug || '-' || substr(dedup_scratch.id, 1, 8)
	WHERE id IN (SELECT id FROM ranked WHERE rn > 1)`

  test("keeps the oldest page's slug and appends an id-derived suffix to newer duplicates", async () => {
    expect.hasAssertions()

    await withScratchTable(async () => {
      await env.DB.prepare(
        'INSERT INTO dedup_scratch (id, workspace_id, slug, created_at) VALUES ' +
          "('p1', 'ws1', 'operations', 100), ('p2', 'ws1', 'operations', 200), " +
          "('p3', 'ws1', 'operations', 300), ('p4', 'ws1', 'other', 100)",
      ).run()

      await env.DB.prepare(DEDUP_SQL).run()

      const { results } = await env.DB.prepare('SELECT id, slug FROM dedup_scratch ORDER BY id').all<{
        id: string
        slug: string
      }>()

      expect(results).toStrictEqual([
        { id: 'p1', slug: 'operations' },
        { id: 'p2', slug: 'operations-p2' },
        { id: 'p3', slug: 'operations-p3' },
        { id: 'p4', slug: 'other' },
      ])
    })
  })

  test("doesn't collide with a pre-existing slug that looks like a row-number suffix", async () => {
    expect.hasAssertions()

    /*
     * Regression case: a plain `-2` / `-3` row-number suffix would collide with an
     * unrelated page that already happens to be named e.g. "operations-2", aborting
     * the UNIQUE INDEX creation that follows this UPDATE. An id-derived suffix can't
     * collide with a pre-existing slug this way.
     */
    await withScratchTable(async () => {
      await env.DB.prepare(
        'INSERT INTO dedup_scratch (id, workspace_id, slug, created_at) VALUES ' +
          "('p1', 'ws1', 'operations', 100), ('p2', 'ws1', 'operations', 200), " +
          "('p3', 'ws1', 'operations-2', 50)",
      ).run()

      await env.DB.prepare(DEDUP_SQL).run()

      const { results } = await env.DB.prepare('SELECT id, slug FROM dedup_scratch ORDER BY id').all<{
        id: string
        slug: string
      }>()
      const slugs = results.map((result) => result.slug)

      expect(new Set(slugs).size).toBe(slugs.length)
      expect(results.find((result) => result.id === 'p1')?.slug).toBe('operations')
      expect(results.find((result) => result.id === 'p3')?.slug).toBe('operations-2')
    })
  })
})
