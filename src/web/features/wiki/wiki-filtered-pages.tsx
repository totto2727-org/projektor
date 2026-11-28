'use client'

import { Array, Predicate, String } from 'effect'
import { useCallback } from 'react'
import type { JSX } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'

import { TagChips } from './tag-chips.tsx'
import { WIKI_PAGE_LIST_ITEM_CLASS } from './wiki-page-list-style.ts'
import type { WikiListItem } from './wiki-page-model.ts'
import { WikiStatusPill } from './wiki-status-pill.tsx'

const renderFilteredWikiPageButton = (
  result: WikiListItem,
  onSelect: React.MouseEventHandler<HTMLButtonElement>,
): JSX.Element => (
  <button type='button' className={WIKI_PAGE_LIST_ITEM_CLASS} data-slug={result.slug} onClick={onSelect}>
    <span className='font-medium'>{result.title}</span>
    {(String.isNonEmpty(result.type ?? '') ||
      String.isNonEmpty(result.status ?? '') ||
      Array.isArrayNonEmpty(result.tags)) && (
      <span className='block mt-[0.15rem]'>
        {isNonEmptyText(result.status) && <WikiStatusPill status={result.status} />}
        <TagChips tags={result.tags} />
      </span>
    )}
  </button>
)

/*
 * PROJ-488: flat, non-hierarchical list shown in the sidebar when a type/status/tag
 * filter is active — filtering the page *tree* (does any descendant match?) is out of
 * scope for this ticket, so an active filter temporarily replaces the tree view instead
 * of pruning it.
 */
export const FilteredPagesList = ({
  loading,
  results,
  onSelect,
}: {
  loading: boolean
  results: WikiListItem[]
  onSelect: (slug: string) => void
}): JSX.Element => {
  const selectPage = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>): void => {
      const { slug } = event.currentTarget.dataset
      if (Predicate.isNotNullish(slug)) {
        onSelect(slug)
      }
    },
    [onSelect],
  )
  if (loading) {
    return <p className='text-[0.8rem] text-text-muted m-0'>Loading…</p>
  }
  if (Array.isArrayEmpty(results)) {
    return <p className='text-[0.8rem] text-text-muted m-0'>No matching pages</p>
  }
  return (
    <ul className='list-none m-0 p-0'>
      {results.map((result) => (
        <li key={result.id}>{renderFilteredWikiPageButton(result, selectPage)}</li>
      ))}
    </ul>
  )
}
