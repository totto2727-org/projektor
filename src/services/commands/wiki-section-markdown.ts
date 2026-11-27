import { String, Array, Iterable, Predicate, Number } from 'effect'

import type { PatchWikiPageInput } from '#contracts/inputs/wiki.ts'
import { hasMultipleItems } from '#contracts/item-count.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'

import { NotFoundError, ValidationError, validationIssues } from './errors.ts'

/*
 * PROJ-490 (R8): a "section" is a markdown ATX heading (`#`..`######`) plus every
 * line up to the next heading of ANY level (or end of document). Headings are
 * addressed by their exact trimmed text; nested subheadings become their own
 * separate sections rather than being folded into their parent's — flat and
 * predictable, and it's what makes the heading lookup a simple linear scan.
 */
const ATX_HEADING_RE = /^(?<markers>#{1,6})\s+(?<heading>.+?)\s*#*\s*$/u

/*
 * PROJ-490: a `#` at the start of a line is only a heading in ordinary block context.
 * Two other blocks routinely contain lines that look exactly like one and must be
 * skipped, or section boundaries land inside them and a patch shreds the page:
 *   - fenced code blocks — `# install deps` in a ```bash block is the single most
 *     common line in a runbook, the PRD's headline page type;
 *   - the leading YAML frontmatter block — `# a yaml comment` sits before any real
 *     heading, so "patching" it would rewrite the metadata block itself.
 */
const FENCE_RE = /^\s{0,3}(?<marker>`{3,}|~{3,})/u
const FRONTMATTER_DELIM_RE = /^---\s*$/u

const FIRST_MARKDOWN_LINE = 0

export interface HeadingSection {
  heading: string
  level: number
  startLine: number
  endLine: number
}

type HeadingStart = Omit<HeadingSection, 'endLine'>

interface HeadingScan {
  fence: string | undefined
  headings: HeadingStart[]
  inFrontmatter: boolean
}

const recordHeadingStart = function recordHeadingStart(headings: HeadingStart[], line: string, index: number): void {
  const match = ATX_HEADING_RE.exec(line)
  if (match) {
    headings.push(
      fieldsInOrder([
        ['level', match[1].length],
        ['heading', match[2].trim()],
        ['startLine', index],
      ]),
    )
  }
}

const scanHeadingLine = function scanHeadingLine(state: HeadingScan, line: string, index: number): HeadingScan {
  if (state.inFrontmatter) {
    return index > FIRST_MARKDOWN_LINE && FRONTMATTER_DELIM_RE.test(line) ? { ...state, inFrontmatter: false } : state
  }
  const marker = FENCE_RE.exec(line)?.groups?.marker
  const { fence } = state
  if (Predicate.isNotNullish(fence)) {
    // A closing fence must use the same character and be at least as long.
    return Predicate.isNotNullish(marker) && marker.startsWith(fence[0]) && marker.length >= fence.length
      ? { ...state, fence: undefined }
      : state
  }
  if (Predicate.isNotNullish(marker)) {
    return { ...state, fence: marker }
  }
  recordHeadingStart(state.headings, line, index)
  return state
}

export const parseHeadingSections = function parseHeadingSections(content: string): HeadingSection[] {
  const lines = content.split('\n')
  // A frontmatter block only counts when `---` is the very first line.
  const initial: HeadingScan = {
    fence: undefined,
    headings: [],
    inFrontmatter: Array.isArrayNonEmpty(lines) && FRONTMATTER_DELIM_RE.test(lines[0]),
  }
  const { headings } = Iterable.reduce(lines, initial, scanHeadingLine)
  return headings.map((heading, index) => {
    const nextIndex = Number.increment(index)
    return fieldsInOrder([
      ['heading', heading.heading],
      ['level', heading.level],
      ['startLine', heading.startLine],
      ['endLine', nextIndex < headings.length ? headings[nextIndex].startLine : lines.length],
    ])
  })
}

export const findSections = function findSections(
  sections: Readonly<HeadingSection[]>,
  heading: string,
): HeadingSection[] {
  const target = heading.trim()
  return sections.filter((section) => section.heading === target)
}

export const extractSectionText = function extractSectionText(content: string, section: HeadingSection): string {
  return content.split('\n').slice(section.startLine, section.endLine).join('\n')
}

const trimTrailingBlankLines = function trimTrailingBlankLines(lines: Readonly<string[]>): string[] {
  const out = [...lines]
  while (Array.isArrayNonEmpty(out) && String.isEmpty(Array.lastNonEmpty(out).trim())) {
    out.pop()
  }
  return out
}

const trimLeadingBlankLines = function trimLeadingBlankLines(lines: Readonly<string[]>): string[] {
  const out = [...lines]
  while (Array.isArrayNonEmpty(out) && String.isEmpty(out[0].trim())) {
    out.shift()
  }
  return out
}

/*
 * PROJ-490: appends at the absolute end of the document, with a single blank-line
 * separator. Never section-scoped, so it has no target section to conflict-check —
 * see patchWikiPage's comment on why append_to_page skips the section-lock entirely.
 */
export const appendToPageEnd = function appendToPageEnd(content: string, text: string): string {
  const trimmed = content.replace(/\s+$/u, '')
  if (String.isEmpty(trimmed)) {
    return `${text.trimEnd()}\n`
  }
  return `${trimmed}\n\n${text.trimEnd()}\n`
}

type SectionPatch = Extract<
  PatchWikiPageInput,
  { op: 'append_to_section' | 'replace_section' | 'insert_after_heading' }
>

const sectionBodyAfterPatch = function sectionBodyAfterPatch(
  bodyLines: Readonly<string[]>,
  patch: SectionPatch,
): string[] {
  if (patch.op === 'append_to_section') {
    const trimmedBody = trimTrailingBlankLines(bodyLines)
    return Array.isArrayNonEmpty(trimmedBody) ? [...trimmedBody, '', ...patch.text.split('\n')] : patch.text.split('\n')
  }
  if (patch.op === 'replace_section') {
    return String.isEmpty(patch.text.trim()) ? [] : patch.text.split('\n')
  }
  const trimmedBody = trimTrailingBlankLines(trimLeadingBlankLines(bodyLines))
  return Array.isArrayNonEmpty(trimmedBody) ? [...patch.text.split('\n'), '', ...trimmedBody] : patch.text.split('\n')
}

/*
 * PROJ-490: applies one of the three heading-addressed ops to `content`, given the
 * section it resolved to (already confirmed to exist in the CURRENT content by the
 * caller). The heading line itself is always preserved — only the body under it
 * (append_to_section/replace_section) or the position right after it
 * (insert_after_heading) changes.
 */
export const applySectionOp = function applySectionOp(
  content: string,
  section: HeadingSection,
  patch: SectionPatch,
): string {
  const lines = content.split('\n')
  const before = lines.slice(FIRST_MARKDOWN_LINE, section.startLine)
  const headingLine = lines[section.startLine]
  const bodyLines = lines.slice(Number.increment(section.startLine), section.endLine)
  const afterLines = lines.slice(section.endLine)

  const newSectionLines = [headingLine, ...sectionBodyAfterPatch(bodyLines, patch)]
  const separator = Array.isArrayNonEmpty(afterLines) ? [''] : []
  return [...before, ...newSectionLines, ...separator, ...afterLines].join('\n')
}

/*
 * PROJ-490 (R8): patch_wiki_page — section-addressed patch ops so multiple agents can
 * co-edit disjoint parts of the same page without conflicting.
 *
 * Conflict detection is deliberately SECTION-scoped, not whole-page: reusing
 * updateWikiPage's baseRevisionId-vs-latest-revision check verbatim would make two
 * agents patching two different sections of the same page conflict with each other
 * just because the page's overall revision advanced — which defeats the entire point
 * of section patch ops (PRD R8: "disjoint-section writes never conflict"). Instead:
 *   1. Resolve the target section in the page's CURRENT content. Missing there ->
 *      NotFoundError with the current heading list (covers both "never existed" and
 *      "existed at base but was deleted/renamed since" — same response shape for both,
 *      since from the caller's perspective they're indistinguishable: the heading they
 *      asked for isn't there to patch).
 *   2. If baseRevisionId doesn't match the page's current latest revision, resolve
 *      the SAME section's text as of baseRevisionId (via the same resolveBaseContent
 *      helper update_wiki_page uses for its whole-page diff) and compare only that
 *      section's text, base vs current. Only reject if that comparison differs —
 *      edits to other sections in between never trip this check.
 * Tradeoff accepted: this compares base-section-text directly against current-section-
 * text, skipping over any intermediate revisions. A section that was edited and then
 * edited BACK to its original text between base and now is (correctly) treated as no
 * conflict — but a section edited by someone else and then re-edited to a different
 * value that happens to text-match some intermediate state is not distinguished from
 * "unchanged since base". This is the same class of approximation update_wiki_page
 * already accepts for its whole-page check (see getLatestRevisionId's TOCTOU note
 * above) — full section-level history tracking is out of scope for R8.
 *
 * append_to_page is exempt from the section-lock entirely: there is no section to
 * compare it against, and it never conflicts with edits to OTHER sections. It is NOT
 * truly race-free, though — this is a whole-page read (currentContent)/modify/write,
 * so two concurrent appends can still race: both read content C, compute C+A and C+B,
 * and the second UPDATE silently overwrites the first (lost update, no conflict
 * surfaced, both callers see 200). See PROJ-524 for tracking; fixing this for real
 * needs either a SQL-level `content = content || ?` append or an optimistic-lock retry,
 * which is out of scope here. baseRevisionId is still required on the input for API
 * consistency and because a revision snapshot is still created either way.
 */
export const findUniqueSectionOrThrow = function findUniqueSectionOrThrow(
  currentSections: Readonly<HeadingSection[]>,
  heading: string,
): HeadingSection {
  const currentMatches = findSections(currentSections, heading)
  if (Array.isArrayEmpty(currentMatches)) {
    throw new NotFoundError(`Heading '${heading}' not found`, {
      currentHeadings: currentSections.map((section) => section.heading),
    })
  }
  /*
   * PROJ-490: heading text is the whole address, so a page carrying the same heading
   * twice (a "## Notes" under two different parents, or an H1 and H2 that read the
   * same) has no unambiguous target. Silently taking the first match would write to a
   * section the caller never looked at — rejected instead, per the PRD's "integrity
   * over convenience" principle.
   */
  if (hasMultipleItems(currentMatches)) {
    throw new ValidationError(
      validationIssues(
        [
          `Heading '${heading}' is ambiguous — it appears ${currentMatches.length} times ` +
            `(levels ${currentMatches.map((selectedHeading) => `h${selectedHeading.level}`).join(', ')}); ` +
            'patch operations need a unique heading',
        ],
        /*
         * PROJ-523: alongside the prose, expose which heading levels collided as a
         * structured field — an agent shouldn't have to regex the sentence to recover
         * this, and NotFoundError's sibling case already hands back currentHeadings.
         */
        { heading: currentMatches.map((selectedHeading) => `h${selectedHeading.level}`) },
      ),
    )
  }
  return currentMatches[0]
}
