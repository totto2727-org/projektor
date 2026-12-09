import { Array, Effect, Iterable, Predicate, String } from 'effect'
import { SecureRandom } from 'effect/crypto'

import { currentEpochSeconds } from '#contracts/time.ts'
import { safeDecodeURIComponent } from '#contracts/urls.ts'

import resolveWikiRedirectSlugTargetsQuery from './sql/resolve-wiki-redirect-slug-targets.sql'
import resolveWikiSlugTargetsQuery from './sql/resolve-wiki-slug-targets.sql'
import resolveWikiTitleTargetsQuery from './sql/resolve-wiki-title-targets.sql'
import type { ServiceCtx } from './types.ts'

const SORT_BEFORE = -1
const SORT_AFTER = 1
const SORT_EQUAL = 0

const comparePageIds = (left: { id: string }, right: { id: string }): number => {
  if (left.id < right.id) {
    return SORT_BEFORE
  }
  return left.id > right.id ? SORT_AFTER : SORT_EQUAL
}

const WIKILINK_RE = /\[\[(?<title>[^\]|]+?)(?:\|[^\]]+?)?\]\]/gu
const MD_LINK_RE = /\[[^\]]*\]\((?<url>[^)\s]+)\)/gu

type ParsedLinkTarget = { kind: 'title'; title: string } | { kind: 'slug'; slug: string }

const extractWikiSlugFromUrl = function extractWikiSlugFromUrl(url: string): string | undefined {
  if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:)?\/\//u.test(url)) {
    return undefined
  }
  const pathSlug = /^\/[wW][iI][kK][iI]\/(?<slug>[A-Za-z0-9-]+)\/?$/u.exec(url)?.groups?.slug
  const raw = pathSlug ?? /[?&]slug=(?<slug>[^&]+)/u.exec(url)?.groups?.slug
  if (Predicate.isNullish(raw) || String.isEmpty(raw)) {
    return raw
  }
  return safeDecodeURIComponent(raw)
}

export const parseWikiLinkTargets = function parseWikiLinkTargets(content: string): ParsedLinkTarget[] {
  const targets: ParsedLinkTarget[] = []
  Iterable.forEach(content.matchAll(WIKILINK_RE), (match) => {
    const title = match.groups?.title.trim() ?? ''
    if (String.isNonEmpty(title)) {
      targets.push({ kind: 'title', title })
    }
  })
  Iterable.forEach(content.matchAll(MD_LINK_RE), (match) => {
    const slug = extractWikiSlugFromUrl(match.groups?.url.trim() ?? '')
    if (Predicate.isNotNullish(slug) && String.isNonEmpty(slug)) {
      targets.push({ kind: 'slug', slug })
    }
  })
  return targets
}

export const foldWikiTitle = function foldWikiTitle(value: string): string {
  return value.normalize('NFC').toLowerCase()
}

const HEAL_BATCH = 200

export const healTitleFolds = async function healTitleFolds(ctx: ServiceCtx): Promise<number> {
  const [pages, links] = await Promise.all([
    ctx.db
      .prepare('SELECT id, title AS t FROM wiki_pages WHERE workspace_id = ? AND title_fold IS NULL LIMIT ?')
      .bind(ctx.workspaceId, HEAL_BATCH)
      .all<{ id: string; t: string }>(),
    ctx.db
      .prepare('SELECT id, target_title AS t FROM wiki_links WHERE workspace_id = ? AND target_fold IS NULL LIMIT ?')
      .bind(ctx.workspaceId, HEAL_BATCH)
      .all<{ id: string; t: string }>(),
  ])
  const statements = [
    ...pages.results.map((result) =>
      ctx.db
        .prepare('UPDATE wiki_pages SET title_fold = ? WHERE id = ? AND workspace_id = ?')
        .bind(foldWikiTitle(result.t), result.id, ctx.workspaceId),
    ),
    ...links.results.map((result) =>
      ctx.db
        .prepare('UPDATE wiki_links SET target_fold = ? WHERE id = ? AND workspace_id = ?')
        .bind(foldWikiTitle(result.t), result.id, ctx.workspaceId),
    ),
  ]
  if (Array.isArrayNonEmpty(statements)) {
    await ctx.db.batch(statements)
  }
  return statements.length
}

const resolveTitleTargets = async function resolveTitleTargets(
  db: D1Database,
  workspaceId: string,
  titles: string[],
): Promise<Map<string, string>> {
  const byLower = new Map<string, string>()
  if (Array.isReadonlyArrayEmpty(titles)) {
    return byLower
  }
  const lowered = [...new Set(titles.map((title) => foldWikiTitle(title)))]
  const wanted = new Set(lowered)
  const rows = await resolveWikiTitleTargetsQuery.run(db, {
    foldedTitlesJson: JSON.stringify(lowered),
    workspaceId,
  })
  const candidates = rows
    .filter((row) => Predicate.isNotNullish(row.titleFold) || wanted.has(foldWikiTitle(row.title)))
    .toSorted((left, right) => left.createdAt - right.createdAt || comparePageIds(left, right))
  Iterable.forEach(candidates, (row) => {
    const key = foldWikiTitle(row.title)
    if (!byLower.has(key)) {
      byLower.set(key, row.id)
    }
  })
  return byLower
}

const resolveSlugTargets = async function resolveSlugTargets(
  db: D1Database,
  workspaceId: string,
  slugs: string[],
): Promise<Map<string, { id: string; title: string }>> {
  const bySlug = new Map<string, { id: string; title: string }>()
  const unique = [...new Set(slugs)]
  if (Array.isArrayEmpty(unique)) {
    return bySlug
  }

  const direct = await resolveWikiSlugTargetsQuery.run(db, {
    slugsJson: JSON.stringify(unique),
    workspaceId,
  })
  Iterable.forEach(direct, (row) => {
    bySlug.set(row.slug, { id: row.id, title: row.title })
  })

  const missing = unique.filter((slug) => !bySlug.has(slug))
  if (Array.isArrayEmpty(missing)) {
    return bySlug
  }
  const redirects = await resolveWikiRedirectSlugTargetsQuery.run(db, {
    pageWorkspaceId: workspaceId,
    redirectWorkspaceId: workspaceId,
    slugsJson: JSON.stringify(missing),
  })
  Iterable.forEach(redirects, (row) => {
    bySlug.set(row.oldSlug, { id: row.id, title: row.title })
  })
  return bySlug
}

interface ResolvedLink {
  targetPageId: string | undefined
  targetTitle: string
  targetText: string
  targetKind: 'title' | 'slug'
}

const resolveTargetsFromMaps = function resolveTargetsFromMaps(
  targets: ParsedLinkTarget[],
  titleMatches: ReadonlyMap<string, string>,
  slugMatches: ReadonlyMap<string, { id: string; title: string }>,
): ResolvedLink[] {
  const resolved = new Map<string, ResolvedLink>()
  Iterable.forEach(targets, (target) => {
    if (target.kind === 'title') {
      const targetPageId = titleMatches.get(foldWikiTitle(target.title))
      const key = targetPageId ?? `title:${foldWikiTitle(target.title)}`
      if (!resolved.has(key)) {
        resolved.set(key, {
          targetPageId,
          targetTitle: target.title,
          targetText: target.title,
          targetKind: 'title',
        })
      }
    } else {
      const page = slugMatches.get(target.slug)
      const key = page?.id ?? `slug:${target.slug.toLowerCase()}`
      if (!resolved.has(key)) {
        resolved.set(key, {
          targetPageId: page?.id,
          targetTitle: page?.title ?? target.slug,
          targetText: target.slug,
          targetKind: 'slug',
        })
      }
    }
  })
  return [...resolved.values()]
}

const resolveLinkTargets = async function resolveLinkTargets(
  db: D1Database,
  workspaceId: string,
  targets: ParsedLinkTarget[],
): Promise<ResolvedLink[]> {
  const [titleMatches, slugMatches] = await Promise.all([
    resolveTitleTargets(
      db,
      workspaceId,
      targets.filter((target) => target.kind === 'title').map((target) => target.title),
    ),
    resolveSlugTargets(
      db,
      workspaceId,
      targets.filter((target) => target.kind === 'slug').map((target) => target.slug),
    ),
  ])
  return resolveTargetsFromMaps(targets, titleMatches, slugMatches)
}

export const resolveLinkTargetsForPages = async function resolveLinkTargetsForPages(
  db: D1Database,
  workspaceId: string,
  pages: { id: string; targets: ParsedLinkTarget[] }[],
): Promise<Map<string, ResolvedLink[]>> {
  const allTargets = pages.flatMap((page) => page.targets)
  const [titleMatches, slugMatches] = await Promise.all([
    resolveTitleTargets(
      db,
      workspaceId,
      allTargets.filter((target) => target.kind === 'title').map((target) => target.title),
    ),
    resolveSlugTargets(
      db,
      workspaceId,
      allTargets.filter((target) => target.kind === 'slug').map((target) => target.slug),
    ),
  ])
  const byPage = new Map<string, ResolvedLink[]>()
  Iterable.forEach(pages, (page) => {
    byPage.set(page.id, resolveTargetsFromMaps(page.targets, titleMatches, slugMatches))
  })
  return byPage
}

// 9 columns x 11 = 99 bound params (D1 cap: 100)
const LINK_INSERT_CHUNK_SIZE = 11

export const buildLinkWriteStatements = Effect.fn('buildLinkWriteStatements')(function* (
  ctx: ServiceCtx,
  sourcePageId: string,
  resolved: ResolvedLink[],
): Effect.fn.Return<D1PreparedStatement[], never, SecureRandom.SecureRandom> {
  const now = currentEpochSeconds()
  const cryptoService = yield* SecureRandom.SecureRandom
  const rows = yield* Effect.forEach(resolved, (link) =>
    Effect.map(cryptoService.uuidV4(), (id) => ({
      id,
      workspaceId: ctx.workspaceId,
      sourcePageId,
      targetPageId: link.targetPageId,
      targetTitle: link.targetTitle,
      targetFold: foldWikiTitle(link.targetTitle),
      targetText: link.targetText,
      targetKind: link.targetKind,
      createdAt: now,
    })),
  )

  const deleteStatement = ctx.db
    .prepare('DELETE FROM wiki_links WHERE source_page_id = ? AND workspace_id = ?')
    .bind(sourcePageId, ctx.workspaceId)
  const batchCount = Math.ceil(rows.length / LINK_INSERT_CHUNK_SIZE)
  const inserts = globalThis.Array.from({ length: batchCount }, (_entry, batchIndex): D1PreparedStatement => {
    const offset = batchIndex * LINK_INSERT_CHUNK_SIZE
    const chunk = rows.slice(offset, offset + LINK_INSERT_CHUNK_SIZE)
    const placeholders = chunk
      .map((row) => `(?, ?, ?, ${Predicate.isNullish(row.targetPageId) ? 'NULL' : '?'}, ?, ?, ?, ?, ?)`)
      .join(', ')
    const params: (string | number)[] = []
    Iterable.forEach(chunk, (row) => {
      params.push(row.id, row.workspaceId, row.sourcePageId)
      if (Predicate.isNotNullish(row.targetPageId)) {
        params.push(row.targetPageId)
      }
      params.push(row.targetTitle, row.targetFold, row.targetText, row.targetKind, row.createdAt)
    })
    return ctx.db
      .prepare(
        `INSERT INTO wiki_links (id, workspace_id, source_page_id, target_page_id, target_title,
						target_fold, target_text, target_kind, created_at) VALUES ${placeholders}`,
      )
      .bind(...params)
  })
  return [deleteStatement, ...inserts]
})

export const buildWikiLinksReindexStatements = Effect.fn('buildWikiLinksReindexStatements')(function* (
  ctx: ServiceCtx,
  source: { id: string; content: string },
): Effect.fn.Return<D1PreparedStatement[], never, SecureRandom.SecureRandom> {
  const targets = parseWikiLinkTargets(source.content)
  yield* Effect.promise(async () => healTitleFolds(ctx))
  const resolved = Array.isArrayNonEmpty(targets)
    ? yield* Effect.promise(async () => resolveLinkTargets(ctx.db, ctx.workspaceId, targets))
    : []
  return yield* buildLinkWriteStatements(ctx, source.id, resolved)
})
