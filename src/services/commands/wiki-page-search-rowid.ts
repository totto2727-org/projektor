const FTS_ROWID_RANDOM_WORD_COUNT = 2

const FTS_ROWID_MINIMUM = 1_099_511_627_776

const FTS_ROWID_HIGH_WORD_RANGE = 1_048_576

const UINT32_RANGE = 4_294_967_296

/*
 * PROJ-816: a new page's wiki_fts rowid. Random 52-bit (safe JS integer), offset past
 * the small rowids migration 0065 backfilled from wiki_pages.rowid; the unique index on
 * wiki_pages.search_rowid backs it.
 */
export const newSearchRowid = function newSearchRowid(): number {
  // oxlint-disable-next-line rules/no-raw-crypto -- FTS row IDs require synchronous random words before the page insert is prepared.
  const [hi, lo] = crypto.getRandomValues(new Uint32Array(FTS_ROWID_RANDOM_WORD_COUNT))
  // 20 + 32 = 52 random bits; + 2^40 stays below Number.MAX_SAFE_INTEGER (2^53).
  return FTS_ROWID_MINIMUM + ((hi % FTS_ROWID_HIGH_WORD_RANGE) * UINT32_RANGE + lo)
}
