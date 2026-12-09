/*
 * PROJ-812: page ids come from crypto.randomUUID() (dashed) or, for pages seeded by
 * migration 0047, lower(hex(randomblob(16))) (32 hex chars, no dashes). Both shapes
 * satisfy the slug pattern ^[a-z0-9-]+$, so a slug could otherwise equal another
 * page's id and make an id-or-slug lookup match two rows.
 */
const ID_SHAPED = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/u

export const isIdShapedSlug = function isIdShapedSlug(slug: string): boolean {
  return ID_SHAPED.test(slug)
}

/*
 * PROJ-820: single source of truth for the wiki hierarchy's maximum nesting depth
 * (root = depth 0 .. WIKI_MAX_NESTING_DEPTH - 1, i.e. 5 levels total).
 */
export const WIKI_MAX_NESTING_DEPTH = 5
