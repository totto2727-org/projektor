import type { JSX } from 'react'

export const PencilIcon = (): JSX.Element => (
  <svg
    width='14'
    height='14'
    viewBox='0 0 24 24'
    fill='none'
    stroke='currentColor'
    strokeWidth='2'
    strokeLinecap='round'
    strokeLinejoin='round'
  >
    <title>Edit</title>
    <path d='M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7' />
    <path d='M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z' />
  </svg>
)

export const SectionDivider = ({ title }: { title: string }): JSX.Element => (
  <div className='flex items-center gap-3 mb-4'>
    <span className='text-[0.7rem] font-semibold uppercase tracking-wider text-text-muted whitespace-nowrap'>
      {title}
    </span>
    <div className='flex-1 h-px bg-border' />
  </div>
)
