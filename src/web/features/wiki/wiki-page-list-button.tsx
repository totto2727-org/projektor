import type { JSX, ReactNode } from 'react'

import { WIKI_PAGE_LIST_ITEM_CLASS } from './wiki-page-list-style.ts'

type WikiPageListButtonProps = {
  result: Readonly<{ slug: string; title: string }>
  onSelect: (slug: string) => void
  children?: ReactNode
}

export const WikiPageListButton = ({ result, onSelect, children }: WikiPageListButtonProps): JSX.Element => (
  <button
    type='button'
    className={WIKI_PAGE_LIST_ITEM_CLASS}
    onClick={() => {
      onSelect(result.slug)
    }}
  >
    <span className='font-medium'>{result.title}</span>
    {children}
  </button>
)
