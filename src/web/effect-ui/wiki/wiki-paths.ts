import type { WikiSeedDataSchema } from '#contracts/web-schemas/wiki.ts'

type Seed = typeof WikiSeedDataSchema.Type
const wikiHome = '/wiki'

export const wikiPagePath = (slug: string): string => `${wikiHome}/${encodeURIComponent(slug)}`

export type WikiManagementAction = 'verify' | 'trash' | 'undo' | 'move'

export const wikiManagementPath = (id: string, action: WikiManagementAction): string =>
  `/wiki/${encodeURIComponent(id)}/${action}`

export const wikiRevisionRestorePath = (id: string, revisionId: string): string =>
  `/wiki/${encodeURIComponent(id)}/revisions/${encodeURIComponent(revisionId)}/restore`

export const wikiHref = (seed: Pick<Seed, 'workspaceSlug' | 'projectId'>, path: string): string => {
  const url = new URL(path, 'https://wiki.invalid')
  url.searchParams.set('workspace', seed.workspaceSlug)
  if (seed.projectId) {
    url.searchParams.set('projectId', seed.projectId)
  } else {
    url.searchParams.set('scope', 'workspace')
  }
  return `${url.pathname}${url.search}`
}

export const wikiAttachmentRemovePath = (scope: Pick<Seed, 'workspaceSlug' | 'projectId'>, id: string): string =>
  wikiHref(scope, `/wiki/${encodeURIComponent(id)}/attachments/remove`)
