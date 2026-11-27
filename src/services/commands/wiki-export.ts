import { and, eq, inArray, isNull } from 'drizzle-orm'
import { Array, Iterable, Predicate, Number } from 'effect'
import { Zip, ZipDeflate } from 'fflate'
import { stringify as stringifyYaml } from 'yaml'
import { flattenError } from 'zod'

import { BYTES_PER_MEBIBYTE } from '#contracts/file-limits.ts'
import { ExportWikiInputSchema } from '#contracts/inputs/wiki.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { drizzle, schema } from '#db'

import { assertProjectAccess } from './access.ts'
import { NotFoundError, ValidationError, validationIssues } from './errors.ts'
import { selectInChunks } from './sql.ts'
import type { ServiceCtx } from './types.ts'

interface ExportedPage {
  id: string
  slug: string
  title: string
  content: string
}

/*
 * A Worker isolate has a 128 MB memory ceiling and uploads allow up to 50 MB per file
 * (MAX_UPLOAD_SIZE in services/files.ts). These caps bound export size before any R2
 * fetch or zip work starts, so an oversized export fails fast with a typed error
 * instead of buffering its way into an OOM/500. The streaming zip build below (buildZip)
 * is the primary defense against memory blowup — these are a belt-and-braces backstop
 * against pathological page counts / attachment totals.
 */
const MAX_EXPORT_PAGES = 500
const EMPTY_EXPORT_BYTES = 0
const MAX_EXPORT_ATTACHMENT_MEBIBYTES = 100
const MAX_EXPORT_ATTACHMENT_BYTES = MAX_EXPORT_ATTACHMENT_MEBIBYTES * BYTES_PER_MEBIBYTE

const assertPageCountAllowed = function assertPageCountAllowed(pageCount: number): void {
  if (pageCount > MAX_EXPORT_PAGES) {
    throw new ValidationError(
      validationIssues([`Export exceeds the ${MAX_EXPORT_PAGES}-page limit (${pageCount} pages)`], {}),
    )
  }
}

const assertExportSizeAllowed = function assertExportSizeAllowed(
  pageCount: number,
  totalAttachmentBytes: number,
): void {
  assertPageCountAllowed(pageCount)
  if (totalAttachmentBytes > MAX_EXPORT_ATTACHMENT_BYTES) {
    throw new ValidationError(
      validationIssues(
        [`Export attachments exceed the ${MAX_EXPORT_ATTACHMENT_BYTES}-byte limit (${totalAttachmentBytes} bytes)`],
        {},
      ),
    )
  }
}

/*
 * PROJ-311: same visibility rule as wiki.ts's assertWikiPageVisible — a workspace-level
 * page (projectId null) is visible to every member; a project-scoped page needs an
 * admin bypass or a group grant on that project.
 */
const requireSpaceVisible = async function requireSpaceVisible(
  ctx: ServiceCtx,
  projectId: string | null,
): Promise<void> {
  if (Predicate.isNullish(projectId)) {
    return
  }
  await assertProjectAccess(ctx, projectId, 'read', { notFoundMessage: 'Project not found' })
}

/*
 * Mirrors wiki.ts's resolvePageByIdOrSlug direct-match branch (no redirect chasing —
 * this is an export utility, not a citation path that needs stale-link tolerance).
 */
const resolveExportRoot = async function resolveExportRoot(
  ctx: ServiceCtx,
  idOrSlug: string,
): Promise<{ id: string; slug: string; title: string; content: string; projectId: string | null }> {
  const orm = drizzle(ctx.db, { schema })
  const row = await orm
    .select({
      id: schema.wikiPages.id,
      slug: schema.wikiPages.slug,
      title: schema.wikiPages.title,
      content: schema.wikiPages.content,
      projectId: schema.wikiPages.projectId,
    })
    .from(schema.wikiPages)
    .where(
      and(
        eq(schema.wikiPages.workspaceId, ctx.workspaceId),
        eq(schema.wikiPages.id, idOrSlug),
        isNull(schema.wikiPages.deletedAt),
      ),
    )
    .get()
  if (row) {
    return row
  }
  const bySlug = await orm
    .select({
      id: schema.wikiPages.id,
      slug: schema.wikiPages.slug,
      title: schema.wikiPages.title,
      content: schema.wikiPages.content,
      projectId: schema.wikiPages.projectId,
    })
    .from(schema.wikiPages)
    .where(
      and(
        eq(schema.wikiPages.workspaceId, ctx.workspaceId),
        eq(schema.wikiPages.slug, idOrSlug),
        isNull(schema.wikiPages.deletedAt),
      ),
    )
    .get()
  if (!bySlug) {
    throw new NotFoundError('Wiki page not found')
  }
  return bySlug
}

/*
 * Mirrors wiki.ts's collectDescendantIds BFS over parent_id, chunked to stay under
 * D1's bound-parameter cap regardless of subtree size (see AGENTS.md's D1 limit note).
 *
 * wiki.ts's validateNewPageParent/validateExistingPageParent enforce "a page's parent
 * must belong to the same project" on every write, so a descendant should never carry
 * a different projectId than the subtree root — but that invariant lives in a file
 * this domain doesn't own, so it's re-asserted here defensively rather than trusted
 * blindly: any row whose projectId doesn't match the root's is dropped rather than
 * exported, so a future regression of that invariant fails closed, not open.
 */
const collectDescendantIds = async function collectDescendantIds(
  ctx: ServiceCtx,
  rootId: string,
  rootProjectId: string | null,
): Promise<string[]> {
  const orm = drizzle(ctx.db, { schema })
  const descendants: string[] = []
  let frontier = [rootId]
  while (Array.isArrayNonEmpty(frontier)) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each frontier supplies the next IDs and must pass the 500-page limit including the root.
    const children = await selectInChunks(orm, frontier, (chunk) =>
      orm
        .select({ id: schema.wikiPages.id, projectId: schema.wikiPages.projectId })
        .from(schema.wikiPages)
        .where(
          and(
            inArray(schema.wikiPages.parentId, chunk),
            eq(schema.wikiPages.workspaceId, ctx.workspaceId),
            isNull(schema.wikiPages.deletedAt),
          ),
        ),
    )
    const inScope = children.filter((child) => (child.projectId ?? null) === rootProjectId)
    frontier = inScope.map((child) => child.id)
    descendants.push(...frontier)
    /*
     * Bail out as soon as the walk itself proves the subtree is oversized, rather than
     * continuing to accumulate ids and only rejecting after pagesByIds fetches every body.
     * +1 accounts for the root page, which isn't in `descendants`.
     */
    assertPageCountAllowed(Number.increment(descendants.length))
  }
  return descendants
}

const pagesByIds = async function pagesByIds(ctx: ServiceCtx, ids: string[]): Promise<ExportedPage[]> {
  const orm = drizzle(ctx.db, { schema })
  return selectInChunks(orm, ids, (chunk) =>
    orm
      .select(
        fieldsInOrder([
          ['id', schema.wikiPages.id],
          ['slug', schema.wikiPages.slug],
          ['title', schema.wikiPages.title],
          ['content', schema.wikiPages.content],
        ]),
      )
      .from(schema.wikiPages)
      .where(
        and(
          inArray(schema.wikiPages.id, chunk),
          eq(schema.wikiPages.workspaceId, ctx.workspaceId),
          isNull(schema.wikiPages.deletedAt),
        ),
      ),
  )
}

/*
 * PROJ-488: a page's frontmatter (if any) already lives inline in `content` — that's
 * the canonical source, and it round-trips through create/update/revisions untouched.
 * A page with no leading `---` block gets a minimal one synthesized here (title only)
 * so every exported file carries frontmatter, per the R15 spec.
 */
const ensureFrontmatter = function ensureFrontmatter(page: ExportedPage): string {
  if (/^---\r?\n/u.test(page.content)) {
    return page.content
  }
  const yamlText = stringifyYaml({ title: page.title }).trimEnd()
  return `---\n${yamlText}\n---\n${page.content}`
}

/*
 * PROJ-426-style: only `kind: "file"` attachments carry a real R2 object (wiki_ref
 * pointer attachments have an empty r2_key and nothing to zip).
 */
const collectAttachments = async function collectAttachments(
  ctx: ServiceCtx,
  pages: Readonly<ExportedPage[]>,
): Promise<{ pageSlug: string; filename: string; r2Key: string; size: number }[]> {
  if (Array.isReadonlyArrayEmpty(pages)) {
    return []
  }
  const orm = drizzle(ctx.db, { schema })
  const bySlug = new Map<string, string>()
  Iterable.forEach(pages, (page) => {
    bySlug.set(page.id, page.slug)
  })
  const pageIds = pages.map((page) => page.id)

  const rows = await selectInChunks(orm, pageIds, (chunk) =>
    orm
      .select({
        entityId: schema.attachments.entityId,
        filename: schema.attachments.filename,
        r2Key: schema.attachments.r2Key,
        size: schema.attachments.size,
      })
      .from(schema.attachments)
      .where(
        and(
          eq(schema.attachments.workspaceId, ctx.workspaceId),
          eq(schema.attachments.entityType, 'wiki_page'),
          inArray(schema.attachments.entityId, chunk),
          eq(schema.attachments.kind, 'file'),
        ),
      ),
  )

  return rows
    .filter((row) => row.r2Key)
    .map((row) => ({
      pageSlug: bySlug.get(row.entityId) ?? row.entityId,
      filename: row.filename,
      r2Key: row.r2Key,
      size: row.size,
    }))
}

const safeZipPathSegment = function safeZipPathSegment(value: string): string {
  // oxlint-disable-next-line no-control-regex -- Intentionally strip control characters from ZIP entry names.
  const stripped = value.replaceAll(/[\\/]/gu, '_').replaceAll(/[\u0000-\u001F]/gu, '')
  return /^\.+$/u.test(stripped) ? '_' : stripped
}

/*
 * Keeps incrementing the collision suffix until it lands on a name nobody has used yet
 * (including previously-renamed names) — a plain "rename once" scheme can produce a
 * second collision (e.g. two "notes.txt" plus a real "1-notes.txt") that silently
 * clobbers a file, since the zip entries are looked up by name.
 */
const reserveUniqueName = function reserveUniqueName(
  usedNames: Set<string>,
  candidate: string,
  altFor: (suffix: number) => string,
): string {
  if (!usedNames.has(candidate)) {
    usedNames.add(candidate)
    return candidate
  }
  let suffix = 1
  let alt = altFor(suffix)
  while (usedNames.has(alt)) {
    suffix = Number.increment(suffix)
    alt = altFor(suffix)
  }
  usedNames.add(alt)
  return alt
}

/*
 * Streams the archive rather than building it fully in memory: fflate's streaming Zip
 * writer emits compressed chunks as each entry is pushed, so the response body never
 * requires holding the complete zip (or every page/attachment at once) in memory. Only
 * one attachment's bytes are held at a time, and the total attachment budget is checked
 * up front (assertExportSizeAllowed) before any R2 fetch happens.
 */
const buildZip = async function buildZip(ctx: ServiceCtx, pages: ExportedPage[]): Promise<ReadableStream<Uint8Array>> {
  const attachments = await collectAttachments(ctx, pages)
  const totalAttachmentBytes = attachments.reduce((sum, attachment) => sum + attachment.size, EMPTY_EXPORT_BYTES)
  assertExportSizeAllowed(pages.length, totalAttachmentBytes)

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      let streamErrored = false
      const failStream = (err: unknown): void => {
        if (streamErrored) {
          return
        }
        streamErrored = true
        controller.error(err)
      }

      const zip = new Zip((err, chunk, final) => {
        if (err) {
          failStream(err)
          return
        }
        if (chunk.length > EMPTY_EXPORT_BYTES) {
          controller.enqueue(chunk)
        }
        if (final) {
          controller.close()
        }
      })

      try {
        const usedNames = new Set<string>()

        Iterable.forEach(pages, (page) => {
          const base = safeZipPathSegment(page.slug || page.id)
          const name = reserveUniqueName(usedNames, `pages/${base}.md`, (suffix) => `pages/${base}-${suffix}.md`)
          const entry = new ZipDeflate(name)
          zip.add(entry)
          entry.push(new TextEncoder().encode(ensureFrontmatter(page)), true)
        })

        // oxlint-disable-next-line rules/no-for-loops -- Visit attachments in archive order so matching filenames receive stable suffixes.
        for (const att of attachments) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- Check for an R2 object before reserving its ZIP name so an orphan consumes no suffix.
          const obj = await ctx.r2.get(att.r2Key)
          // Orphaned rows have no object to export.
          if (obj) {
            const dir = safeZipPathSegment(att.pageSlug)
            const filename = safeZipPathSegment(att.filename)
            const name = reserveUniqueName(
              usedNames,
              `attachments/${dir}/${filename}`,
              (suffix) => `attachments/${dir}/${suffix}-${filename}`,
            )
            const entry = new ZipDeflate(name)
            zip.add(entry)
            // oxlint-disable-next-line eslint/no-await-in-loop -- Finish this ZIP entry before fetching the next object so a read failure stops later requests.
            const bytes = new Uint8Array(await obj.arrayBuffer())
            entry.push(bytes, true)
          }
        }

        zip.end()
      } catch (error) {
        failStream(error)
      }
    },
  })
}

export const exportWiki = async function exportWiki(
  ctx: ServiceCtx,
  input: unknown,
): Promise<{ filename: string; stream: ReadableStream<Uint8Array> }> {
  const parsed = ExportWikiInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const { data } = parsed

  if (data.scope === 'space') {
    await requireSpaceVisible(ctx, data.projectId ?? null)

    const orm = drizzle(ctx.db, { schema })
    const pages = await orm
      .select({
        id: schema.wikiPages.id,
        slug: schema.wikiPages.slug,
        title: schema.wikiPages.title,
        content: schema.wikiPages.content,
      })
      .from(schema.wikiPages)
      .where(
        and(
          eq(schema.wikiPages.workspaceId, ctx.workspaceId),
          // PROJ-813: trashed pages never leave the workspace via export.
          isNull(schema.wikiPages.deletedAt),
          data.projectId ? eq(schema.wikiPages.projectId, data.projectId) : isNull(schema.wikiPages.projectId),
        ),
      )
      /*
       * Fetch one row past the cap so an oversized space can be rejected here, before
       * content bodies for the full (potentially huge) page set are ever loaded.
       */
      .limit(Number.increment(MAX_EXPORT_PAGES))
    assertPageCountAllowed(pages.length)

    const stream = await buildZip(ctx, pages)
    const filename = data.projectId ? `wiki-export-${data.projectId}.zip` : 'wiki-export-workspace.zip'
    return { filename, stream }
  }

  const root = await resolveExportRoot(ctx, data.pageId)
  await requireSpaceVisible(ctx, root.projectId)
  const descendantIds = await collectDescendantIds(ctx, root.id, root.projectId)
  const pages = await pagesByIds(ctx, [root.id, ...descendantIds])

  const stream = await buildZip(ctx, pages)
  return { filename: `wiki-export-${root.slug}.zip`, stream }
}
