import { isNonEmptyText } from '#contracts/non-empty-text.ts'

export const PROJECT_FORM_PATH = '/projects/new'
export const PROJECT_DESCRIPTION_PATH = '/projects/description'
export const PROJECT_ARCHIVE_PATH = '/projects/archive'

export const projectHref = (
  input: Readonly<{
    id: string
    slug: string | undefined
    workspaceSlug: string
  }>,
): string => {
  const path = isNonEmptyText(input.slug) ? `/projects/view/${encodeURIComponent(input.slug)}` : '/projects/view'
  const query = new URLSearchParams({ projectId: input.id, workspace: input.workspaceSlug })
  return `${path}?${query}`
}
