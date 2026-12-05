import type { WikiSeedDataSchema } from '#contracts/web-schemas/wiki.ts'

type Seed = typeof WikiSeedDataSchema.Type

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
