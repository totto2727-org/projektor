import { Schema } from 'effect'

import { structInOrder } from './ordered-schema.ts'

const WikiFreshnessCodec = Schema.OptionFromNullOr(
  structInOrder([
    ['state', Schema.Literals(['fresh', 'stale', 'unverified'])],
    ['staleSince', Schema.OptionFromNullOr(Schema.Number)],
  ]),
)

export type ComputedWikiFreshness = Schema.Schema.Type<typeof WikiFreshnessCodec>
export const WikiFreshnessWire = Schema.toEncoded(WikiFreshnessCodec)
export const encodeWikiFreshness = Schema.encodeEffect(WikiFreshnessCodec)
