'use client'
import type { JSX } from 'react'

import type { Issue } from '#contracts/web-schemas/issues.ts'
import type { RequestScope, WorkspaceMembership } from '#core/web/scope.ts'
import { MyIssues } from '@/features/issues/components/my-issues.tsx'

export type ScopedIssue = Issue & Readonly<{ workspaceSlug: string }>
export type MyIssuesInitialData = Readonly<{
  issues: Readonly<ScopedIssue[]>
  memberships: Readonly<WorkspaceMembership[]>
}>
export const MyIssuesPage = ({
  initialData,
}: {
  scope: RequestScope
  initialData: MyIssuesInitialData
}): JSX.Element => (
  <section>
    <h1 className='text-2xl font-bold mb-6'>My Issues</h1>
    <MyIssues initialData={initialData} />
  </section>
)
