import { Effect } from 'effect'
import { SecureRandom } from 'effect/crypto'

const FTS_ROWID_RANDOM_BYTE_COUNT = 8
const FTS_ROWID_HIGH_WORD_OFFSET = 0
const FTS_ROWID_LOW_WORD_OFFSET = 4

const FTS_ROWID_MINIMUM = 1_099_511_627_776

const FTS_ROWID_HIGH_WORD_RANGE = 1_048_576

const UINT32_RANGE = 4_294_967_296

/*
 * PROJ-816: a new page's wiki_fts rowid. Random 52-bit (safe JS integer), offset past
 * the small rowids migration 0065 backfilled from wiki_pages.rowid; the unique index on
 * wiki_pages.search_rowid backs it.
 */
export const newSearchRowid = Effect.fn('newSearchRowid')(function* (): Effect.fn.Return<
  number,
  never,
  SecureRandom.SecureRandom
> {
  const { buffer, byteOffset, byteLength } = yield* SecureRandom.SecureRandom.use((service) =>
    service.randomBytes(FTS_ROWID_RANDOM_BYTE_COUNT),
  )
  const view = new DataView(buffer, byteOffset, byteLength)
  const hi = view.getUint32(FTS_ROWID_HIGH_WORD_OFFSET)
  const lo = view.getUint32(FTS_ROWID_LOW_WORD_OFFSET)
  // 20 + 32 = 52 random bits; + 2^40 stays below Number.MAX_SAFE_INTEGER (2^53).
  return FTS_ROWID_MINIMUM + ((hi % FTS_ROWID_HIGH_WORD_RANGE) * UINT32_RANGE + lo)
})
