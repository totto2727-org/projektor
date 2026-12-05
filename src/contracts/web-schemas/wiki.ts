import { Schema } from 'effect'

import { structInOrder } from '#contracts/ordered-schema.ts'

const strings = Schema.mutable(Schema.Array(Schema.String))
const nullable = Schema.NullOr(Schema.String)
export const Freshness = Schema.NullOr(
  structInOrder([
    ['state', Schema.Literals(['fresh', 'stale', 'unverified'])],
    ['staleSince', Schema.NullOr(Schema.Number)],
  ]),
)
export const ListItem = structInOrder([
  ['id', Schema.String],
  ['slug', Schema.String],
  ['title', Schema.String],
  ['type', nullable],
  ['status', nullable],
  ['tags', strings],
])
export const Page = structInOrder([
  ['id', Schema.String],
  ['slug', Schema.String],
  ['title', Schema.String],
  ['content', Schema.String],
  ['revisionId', Schema.optional(nullable)],
  ['project_id', nullable],
  ['parent_id', nullable],
  ['updated_at', Schema.Number],
  ['type', nullable],
  ['tags', strings],
  ['status', nullable],
  ['verified_at', Schema.NullOr(Schema.Number)],
  ['verified_by', nullable],
  ['owners', strings],
  ['verify_interval', Schema.NullOr(Schema.Number)],
  ['freshness', Freshness],
])
export const Revision = structInOrder([
  ['id', Schema.String],
  ['author_id', nullable],
  ['author_name', nullable],
  ['created_at', Schema.Number],
  ['summary', nullable],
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
  ['freshness', Freshness],
])
export const SearchResult = structInOrder([
  ['id', Schema.String],
  ['slug', Schema.String],
  ['title', Schema.String],
  ['project_id', nullable],
  ['excerpt', nullable],
  ['type', nullable],
  ['tags', strings],
  ['status', nullable],
  ['freshness', Freshness],
])
export const Draft = Schema.NullOr(
  structInOrder([
    ['title', Schema.String],
    ['content', Schema.String],
    ['baseRevisionId', nullable],
    ['updatedAt', Schema.Number],
  ]),
)
export const DraftState = Schema.Struct({ draft: Draft, revision: nullable })
export const DraftRevision = Schema.Struct({ ok: Schema.Literal(true), revision: Schema.String })
export const Published = structInOrder([
  ['ok', Schema.Literal(true)],
  ['draftRevision', nullable],
])
export const DraftPrecondition = Schema.Struct({ expectedDraftRevision: nullable })

const TreeLeaf = structInOrder([
  ['id', Schema.String],
  ['slug', Schema.String],
  ['title', Schema.String],
  ['type', nullable],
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
  ['page', Schema.NullOr(Page)],
  ['tree', Tree],
  ['templates', Schema.mutable(Schema.Array(Template))],
  ['stalePages', Schema.mutable(Schema.Array(StalePage))],
  ['filteredPages', Schema.mutable(Schema.Array(ListItem))],
  ['searchResults', Schema.mutable(Schema.Array(SearchResult))],
  ['revisions', Schema.mutable(Schema.Array(Revision))],
  ['attachments', Schema.mutable(Schema.Array(Attachment))],
  ['draft', Draft],
  ['draftRevision', Schema.optional(nullable)],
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
  ['verifiedAt', Schema.NullOr(Schema.Number)],
  ['verifiedBy', nullable],
  ['freshness', Freshness],
])
