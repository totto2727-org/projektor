import { Array, Effect, Iterable, Number, Option, Predicate, Schema } from 'effect'
import { Zip, ZipDeflate } from 'fflate'
import { stringify as stringifyYaml } from 'yaml'

import { BYTES_PER_MEBIBYTE } from '#contracts/file-limits.ts'
import { decodeEffectWith } from '#contracts/inputs/common.ts'
import { ExportWikiInputSchema } from '#contracts/inputs/wiki.ts'
import {
  collectAttachments,
  findExportRoot,
  listExportChildPages,
  pagesByIds,
  pagesInSpace,
} from '#services/wiki-export.ts'
import type { ExportedAttachment, ExportedPage } from '#services/wiki-export.ts'

import { assertProjectAccess } from './access.ts'
import { NotFoundError, ValidationError, validationIssues } from './errors.ts'
import type { ServiceCtx } from './types.ts'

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

const assertPageCountAllowed = function assertPageCountAllowed(
  pageCount: number,
): Effect.Effect<void, ValidationError> {
  return pageCount > MAX_EXPORT_PAGES
    ? Effect.fail(
        new ValidationError(
          validationIssues([`Export exceeds the ${MAX_EXPORT_PAGES}-page limit (${pageCount} pages)`]),
        ),
      )
    : Effect.void
}

const assertExportSizeAllowed = function assertExportSizeAllowed(
  pageCount: number,
  totalAttachmentBytes: number,
): Effect.Effect<void, ValidationError> {
  return Effect.gen(function* () {
    yield* assertPageCountAllowed(pageCount)
    if (totalAttachmentBytes > MAX_EXPORT_ATTACHMENT_BYTES) {
      yield* Effect.fail(
        new ValidationError(
          validationIssues([
            `Export attachments exceed the ${MAX_EXPORT_ATTACHMENT_BYTES}-byte limit (${totalAttachmentBytes} bytes)`,
          ]),
        ),
      )
    }
  })
}

/*
 * PROJ-311: same visibility rule as wiki.ts's assertWikiPageVisible — a workspace-level
 * page (projectId null) is visible to every member; a project-scoped page needs an
 * admin bypass or a group grant on that project.
 */
const requireSpaceVisible = Effect.fn('requireSpaceVisible')(function* (ctx: ServiceCtx, projectId?: string | null) {
  if (Predicate.isNullish(projectId)) {
    return
  }
  yield* assertProjectAccess(ctx, projectId, { mode: 'read', notFoundMessage: 'Project not found' })
})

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
const collectDescendantIds = function collectDescendantIds(
  ctx: ServiceCtx,
  rootId: string,
  rootProjectId: string | null,
): Effect.Effect<string[], unknown> {
  return Effect.gen(function* () {
    const descendants: string[] = []
    const visit = (frontier: string[]): Effect.Effect<void, unknown> =>
      Effect.gen(function* () {
        if (Array.isArrayEmpty(frontier)) {
          return
        }
        const children = yield* listExportChildPages(ctx, frontier)
        const inScope = children.filter((child) => child.projectId === rootProjectId)
        const next = inScope.map((child) => child.id)
        descendants.push(...next)
        yield* assertPageCountAllowed(Number.increment(descendants.length))
        yield* visit(next)
      })
    yield* visit([rootId])
    return descendants
  })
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

const safeZipPathSegment = function safeZipPathSegment(value: string): string {
  // oxlint-disable-next-line no-control-regex -- Intentionally strip control characters from ZIP entry names.
  const stripped = value.replaceAll(/[\\/]/gu, '_').replaceAll(/[\u0000-\u001F]/gu, '')
  return /^\.+$/u.test(stripped) ? '_' : stripped
}

const INITIAL_COLLISION_SUFFIX = 1

/*
 * Keeps incrementing the collision suffix until it lands on a name nobody has used yet
 * (including previously-renamed names) — a plain "rename once" scheme can produce a
 * second collision (e.g. two "notes.txt" plus a real "1-notes.txt") that silently
 * clobbers a file, since the zip entries are looked up by name.
 *
 * Every reserved name stores its next suffix, so one get both detects a free name and
 * retrieves the next suffix for a repeated candidate.
 */
const reserveUniqueName = function reserveUniqueName(
  reservedNames: Map<string, number>,
  candidate: string,
  altFor: (suffix: number) => string,
): string {
  const nextSuffix = reservedNames.get(candidate)
  if (Predicate.isNullish(nextSuffix)) {
    reservedNames.set(candidate, INITIAL_COLLISION_SUFFIX)
    return candidate
  }
  const alternatives = Iterable.map(Iterable.range(nextSuffix), (suffix) => ({ suffix, alt: altFor(suffix) }))
  const { suffix, alt } = Option.getOrThrow(Iterable.findFirst(alternatives, (entry) => !reservedNames.has(entry.alt)))
  reservedNames.set(candidate, Number.increment(suffix))
  reservedNames.set(alt, INITIAL_COLLISION_SUFFIX)
  return alt
}

/*
 * Streams the archive rather than building it fully in memory: fflate's streaming Zip
 * writer emits compressed chunks as each entry is pushed, so the response body never
 * requires holding the complete zip (or every page/attachment at once) in memory. Only
 * one attachment's bytes are held at a time, and the total attachment budget is checked
 * up front (assertExportSizeAllowed) before any R2 fetch happens.
 */
const buildZip = function buildZip(
  ctx: ServiceCtx,
  pages: ExportedPage[],
  attachments: ExportedAttachment[],
): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const zip = new Zip((err, chunk, final) => {
        if (err) {
          controller.error(err)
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
        const reservedNames = new Map<string, number>()

        Iterable.forEach(pages, (page) => {
          const base = safeZipPathSegment(page.slug || page.id)
          const name = reserveUniqueName(reservedNames, `pages/${base}.md`, (suffix) => `pages/${base}-${suffix}.md`)
          const entry = new ZipDeflate(name)
          zip.add(entry)
          entry.push(new TextEncoder().encode(ensureFrontmatter(page)), true)
        })

        await globalThis.Array.fromAsync(attachments, async (att) => {
          const obj = await ctx.r2.get(att.r2Key)
          // Orphaned rows have no object to export.
          if (obj) {
            const dir = safeZipPathSegment(att.pageSlug)
            const filename = safeZipPathSegment(att.filename)
            const name = reserveUniqueName(
              reservedNames,
              `attachments/${dir}/${filename}`,
              (suffix) => `attachments/${dir}/${suffix}-${filename}`,
            )
            const entry = new ZipDeflate(name)
            zip.add(entry)
            const bytes = new Uint8Array(await obj.arrayBuffer())
            entry.push(bytes, true)
          }
        })

        zip.end()
      } catch (error) {
        controller.error(error)
      }
    },
  })
}

const buildValidatedZip = Effect.fn('buildValidatedZip')(function* (
  ctx: ServiceCtx,
  pages: ExportedPage[],
  attachments: ExportedAttachment[],
) {
  const totalAttachmentBytes = attachments.reduce((sum, attachment) => sum + attachment.size, EMPTY_EXPORT_BYTES)
  yield* assertExportSizeAllowed(pages.length, totalAttachmentBytes)
  return buildZip(ctx, pages, attachments)
})

const decodeExportWiki = Schema.decodeUnknownResult(ExportWikiInputSchema)

export const exportWiki = Effect.fn('exportWiki')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<{ filename: string; stream: ReadableStream<Uint8Array> }, unknown> {
  const data = yield* decodeEffectWith(decodeExportWiki, input)

  if (data.scope === 'space') {
    yield* requireSpaceVisible(ctx, data.projectId)

    const pages = yield* pagesInSpace(ctx, data.projectId, Number.increment(MAX_EXPORT_PAGES))
    yield* assertPageCountAllowed(pages.length)

    const attachments = yield* collectAttachments(ctx, pages)
    const stream = yield* buildValidatedZip(ctx, pages, attachments)
    const projectId = data.projectId ?? ''
    const filename = projectId ? `wiki-export-${projectId}.zip` : 'wiki-export-workspace.zip'
    return { filename, stream }
  }

  const root = yield* findExportRoot(ctx, data.pageId)
  if (!root) {
    return yield* Effect.fail(new NotFoundError('Wiki page not found'))
  }
  yield* requireSpaceVisible(ctx, root.projectId)
  const descendantIds = yield* collectDescendantIds(ctx, root.id, root.projectId)
  const pages = yield* pagesByIds(ctx, [root.id, ...descendantIds])

  const attachments = yield* collectAttachments(ctx, pages)
  const stream = yield* buildValidatedZip(ctx, pages, attachments)
  return { filename: `wiki-export-${root.slug}.zip`, stream }
})
