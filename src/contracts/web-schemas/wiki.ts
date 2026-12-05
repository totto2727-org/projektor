import { Schema } from 'effect'

import { structInOrder } from '#contracts/ordered-schema.ts'
import { WikiFreshnessSchema } from '#contracts/wiki-freshness.ts'

const strings = Schema.mutable(Schema.Array(Schema.String))
const optionalString = Schema.optional(Schema.String)
const optionalNumber = Schema.optional(Schema.Number)
const optionalFreshness = Schema.optional(WikiFreshnessSchema)
export const ListItem = structInOrder([
  ['id', Schema.String],
  ['slug', Schema.String],
  ['title', Schema.String],
  ['type', optionalString],
  ['status', optionalString],
  ['tags', strings],
])
export const Page = structInOrder([
  ['id', Schema.String],
  ['slug', Schema.String],
  ['title', Schema.String],
  ['content', Schema.String],
  ['revisionId', optionalString],
  ['project_id', optionalString],
  ['parent_id', optionalString],
  ['updated_at', Schema.Number],
  ['type', optionalString],
  ['tags', strings],
  ['status', optionalString],
  ['verified_at', optionalNumber],
  ['verified_by', optionalString],
  ['owners', strings],
  ['verify_interval', optionalNumber],
  ['freshness', optionalFreshness],
])
export const Revision = structInOrder([
  ['id', Schema.String],
  ['author_id', optionalString],
  ['author_name', optionalString],
  ['created_at', Schema.Number],
  ['summary', optionalString],
])
export const Attachment = structInOrder([
  ['id', Schema.String],
  ['filename', Schema.String],
  ['contentType', Schema.String],
  ['size', Schema.Number],
  ['createdAt', Schema.Number],
])
export const Template = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  title: Schema.String,
})
export const StalePage = structInOrder([
  ['id', Schema.String],
  ['slug', Schema.String],
  ['title', Schema.String],
  ['freshness', optionalFreshness],
])
export const SearchResult = structInOrder([
  ['id', Schema.String],
  ['slug', Schema.String],
  ['title', Schema.String],
  ['project_id', optionalString],
  ['excerpt', optionalString],
  ['type', optionalString],
  ['tags', strings],
  ['status', optionalString],
  ['freshness', optionalFreshness],
])
const Draft = structInOrder([
  ['title', Schema.String],
  ['content', Schema.String],
  ['baseRevisionId', optionalString],
  ['updatedAt', Schema.Number],
])
export const DraftState = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('found'), draft: Draft, revision: optionalString }),
  Schema.Struct({ kind: Schema.Literal('missing'), revision: optionalString }),
])
export const DraftRevision = Schema.Struct({ ok: Schema.Literal(true), revision: Schema.String })
export const Published = structInOrder([
  ['ok', Schema.Literal(true)],
  ['draftRevision', optionalString],
])

const TreeLeaf = structInOrder([
  ['id', Schema.String],
  ['slug', Schema.String],
  ['title', Schema.String],
  ['type', optionalString],
])
type WikiTreeNode = typeof TreeLeaf.Type & { children: WikiTreeNode[] }
export const TreeNode: Schema.Codec<WikiTreeNode> = Schema.suspend(() =>
  Schema.Struct({ ...TreeLeaf.fields, children: Schema.mutable(Schema.Array(TreeNode)) }),
)
export const Tree = Schema.mutable(Schema.Array(TreeNode))

const WikiProjectOptionSchema = Schema.Struct({
  id: Schema.String,
  key: Schema.String,
  name: Schema.String,
  workspace_slug: Schema.String,
})
export const WikiSeedDataSchema = structInOrder([
  ['page', Schema.optional(Page)],
  ['tree', Tree],
  ['templates', Schema.mutable(Schema.Array(Template))],
  ['stalePages', Schema.mutable(Schema.Array(StalePage))],
  ['filteredPages', Schema.mutable(Schema.Array(ListItem))],
  ['searchResults', Schema.mutable(Schema.Array(SearchResult))],
  ['revisions', Schema.mutable(Schema.Array(Revision))],
  ['attachments', Schema.mutable(Schema.Array(Attachment))],
  ['draft', Schema.optional(Draft)],
  ['draftRevision', optionalString],
  ['draftStatus', Schema.Literals(['ready', 'failed'])],
  ['projects', Schema.mutable(Schema.Array(WikiProjectOptionSchema))],
  ['workspaceSlug', Schema.String],
  ['projectId', Schema.String],
  ['slug', Schema.String],
  ['filterType', Schema.String],
  ['filterStatus', Schema.String],
  ['filterTags', Schema.String],
  ['searchQuery', Schema.String],
  ['createTitle', Schema.String],
  ['mode', Schema.Literals(['create', 'edit', 'read'])],
  ['publicViewer', Schema.Boolean],
])
export const Ok = Schema.Struct({ ok: Schema.Literal(true) })
export const Created = Schema.Struct({ id: Schema.String, slug: Schema.String })
export const Deleted = structInOrder([
  ['ok', Schema.Literal(true)],
  ['deletedCount', Schema.Number],
  ['linkedByCount', Schema.Number],
])
export const Restored = structInOrder([
  ['ok', Schema.Literal(true)],
  ['id', Schema.String],
  ['slug', Schema.String],
  ['restoredCount', Schema.Number],
])
export const SavedDraft = structInOrder([
  ['ok', Schema.Literal(true)],
  ['pageId', Schema.String],
  ['updatedAt', Schema.Number],
  ['revision', Schema.String],
])
export const Verified = structInOrder([
  ['ok', Schema.Literal(true)],
  ['verifiedAt', optionalNumber],
  ['verifiedBy', optionalString],
  ['freshness', optionalFreshness],
])
