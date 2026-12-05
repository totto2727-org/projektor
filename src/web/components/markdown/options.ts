import { Schema } from 'effect'

const PageLink = Schema.Struct({ title: Schema.mutableKey(Schema.String), slug: Schema.mutableKey(Schema.String) })
const PageLinks = Schema.Array(PageLink)

const MarkdownOptionsSchema = Schema.Struct({
  pages: Schema.optional(PageLinks),
  workspaceSlug: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
})

export type MarkdownOptions = typeof MarkdownOptionsSchema.Type

export const decodeMarkdownOptions = Schema.decodeResult(Schema.fromJsonString(MarkdownOptionsSchema))
