'use client'
import type { JSX } from 'react'

import type { SortKey } from '@/features/issues/components/board-utils.ts'

import { SortableHeader } from './sortable-header.tsx'

export const BacklogTableHead = ({
  sortBy,
  sortDir,
  onSort,
}: {
  sortBy: SortKey
  sortDir: 'asc' | 'desc'
  onSort: (key: SortKey) => void
}): JSX.Element => (
  <thead>
    <tr className='bg-surface'>
      <th className='w-8 px-2 py-2 border-b-2 border-border' scope='col' aria-label='Reorder' />
      <SortableHeader label='#' sortKey='number' sortBy={sortBy} sortDir={sortDir} onSort={onSort} />
      <SortableHeader
        label='Title'
        sortKey='title'
        sortBy={sortBy}
        sortDir={sortDir}
        onSort={onSort}
        extraClass='w-full'
      />
      <SortableHeader label='Priority' sortKey='priority' sortBy={sortBy} sortDir={sortDir} onSort={onSort} />
      <SortableHeader label='Assignee' sortKey='assignee' sortBy={sortBy} sortDir={sortDir} onSort={onSort} />
      <SortableHeader label='Status' sortKey='status' sortBy={sortBy} sortDir={sortDir} onSort={onSort} />
    </tr>
  </thead>
)
