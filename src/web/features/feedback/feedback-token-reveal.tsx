import type { JSX, ReactNode } from 'react'

export const FeedbackTokenReveal = ({ token, children }: { token: string; children: ReactNode }): JSX.Element => (
  <div className='bg-surface border border-border rounded-md p-4'>
    <p className='text-danger-text text-[0.8rem] my-1'>
      ⚠ Copy this token now — you won&apos;t be able to see it again.
    </p>
    <code className='block font-mono text-[0.8rem] px-2 py-[0.375rem] bg-bg border border-border rounded break-all'>
      {token}
    </code>
    {children}
  </div>
)
