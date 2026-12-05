import { String, Predicate } from 'effect'

import { slugify } from '@/features/issues/lib/slugify.ts'

interface IssueRouteIdentity {
  project_key?: string | null | undefined
  number: number
  title: string
  id?: string | undefined
}

/**
 * Issue identity crosses route boundaries with explicit authorized workspace scope.
 *
 * @param {IssueRouteIdentity} issue The issue identity and title used for its canonical or fallback route.
 * @param {string} workspaceSlug The authorized workspace selector to carry in the URL.
 * @returns {string} The relative issue URL, or a fragment when no issue route can be formed.
 */
export const issueUrl = function issueUrl(
  { project_key: projectSlug, number: issueNumber, title, id: fallbackId }: IssueRouteIdentity,
  workspaceSlug?: string,
): string {
  if (
    (Predicate.isNullish(projectSlug) || String.isEmpty(projectSlug)) &&
    (Predicate.isNullish(fallbackId) || String.isEmpty(fallbackId))
  ) {
    return '#'
  }
  const url = new URL(
    Predicate.isNotNullish(projectSlug) && String.isNonEmpty(projectSlug)
      ? `/projects/${encodeURIComponent(projectSlug)}/issues/${issueNumber}/${slugify(title)}`
      : '/issues/view',
    'https://frontend.invalid',
  )
  if (
    (Predicate.isNullish(projectSlug) || String.isEmpty(projectSlug)) &&
    Predicate.isNotNullish(fallbackId) &&
    String.isNonEmpty(fallbackId)
  ) {
    url.searchParams.set('id', fallbackId)
  }
  if (Predicate.isNotNullish(workspaceSlug) && String.isNonEmpty(workspaceSlug)) {
    url.searchParams.set('workspace', workspaceSlug)
  }
  return `${url.pathname}${url.search}${url.hash}`
}
