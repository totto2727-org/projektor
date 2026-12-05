import { Option, Schema, SchemaTransformation } from 'effect'

export const BrandOverride = Schema.OptionFromNullOr(Schema.String).pipe(
  Schema.decodeTo(
    Schema.UndefinedOr(Schema.String),
    SchemaTransformation.transform({ decode: Option.getOrUndefined, encode: Option.fromUndefinedOr }),
  ),
)
