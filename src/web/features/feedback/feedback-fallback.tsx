import type { JSX } from 'react'

export const NeedProject = (): JSX.Element => (
  <section className='p-6 bg-surface border border-border rounded-lg'>
    <h1 className='m-0'>Choose a project</h1>
    <p className='text-text-muted'>Feedback sources are managed within a project.</p>
  </section>
)
export const NotFound = (): JSX.Element => (
  <section className='p-6 text-center text-text-muted bg-surface rounded-lg border border-border'>
    Feedback source not found.
  </section>
)
