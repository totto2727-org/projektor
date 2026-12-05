const slugifyForUrl = function slugifyForUrl(text: string): string {
  return text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, '-')
    .replaceAll(/^-|-$/gu, '')
}

/**
 * Canonical web UI path for an issue (PROJ-307). The web app's route only resolves
 * on project key + number — the trailing slug is cosmetic and doesn't need to match
 * exactly, so it's safe to (re)compute here independently of the client.
 *
 * @param {string} projectKey The project key used by the issue route.
 * @param {number} number The issue number within that project.
 * @param {string} title The title used to generate the trailing slug.
 * @returns {string} The root-relative issue path with a cosmetic title slug.
 */
export const issuePath = function issuePath(projectKey: string, number: number, title: string): string {
  return `/projects/${projectKey}/issues/${number}/${slugifyForUrl(title)}`
}

/**
 * Canonical web UI path for a wiki page (PROJ-307; path-routed since PROJ-487).
 * Slugs are unique per workspace (PROJ-483), so no project disambiguator is needed.
 *
 * @param {string} slug The page slug in the selected workspace.
 * @returns {string} The root-relative Wiki path with the slug encoded as one segment.
 */
export const wikiPagePath = function wikiPagePath(slug: string): string {
  return `/wiki/${encodeURIComponent(slug)}`
}

export const withWikiPageUrl = <Row extends { slug: string }>(row: Row): Row & { url: string } => ({
  ...row,
  url: wikiPagePath(row.slug),
})

/*
 * PROJ-510/PROJ-512: decodeURIComponent throws on a malformed percent-escape (e.g. a
 * bare "%" not followed by two hex digits). Callers that parse a slug out of a raw URL
 * or path segment (wiki-links.ts's extractWikiSlugFromUrl, worker.ts's SSR fallback)
 * want "not decodable" treated as "no slug", not a crash.
 */
export const safeDecodeURIComponent = function safeDecodeURIComponent(raw: string): string | null {
  try {
    return decodeURIComponent(raw)
  } catch {
    // oxlint-disable-next-line unicorn/no-null -- Invalid percent escapes are part of this exported decoder's documented null result.
    return null
  }
}
