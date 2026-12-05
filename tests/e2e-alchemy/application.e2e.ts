import { test } from '@playwright/test'

import { registerBrowserAudit } from './browser-audit.ts'
import { verifyCharts, verifyDrawer } from './chart-scenario.ts'
import { verifyIssueReviews } from './issue-review-scenario.ts'
import { verifyColdHtml, verifyNativeCreation } from './native-navigation-scenarios.ts'
import { verifyApiPersistence, verifyMyIssues } from './persistence-scenarios.ts'
import { verifyReaderRoutes, verifyDatasetNavigation, verifyWorkspaceSelection } from './reader-navigation-scenarios.ts'
import { verifyWorkspaceReviews } from './workspace-review-scenario.ts'

registerBrowserAudit()

test('API and Web share private Core persistence without adapter DB bindings', verifyApiPersistence)
test('My Issues uses one open-work table ordered by progress, priority and latest update', verifyMyIssues)
test(
  'issue review targets persist optional selection and four statuses across focused views and issue summaries',
  verifyIssueReviews,
)
test(
  'workspace review spans projects and unassigned issues with native filtered pagination and search',
  verifyWorkspaceReviews,
)
test('shared native charts expose raw flow counts', verifyCharts)
test('wiki mobile drawer keeps the header accessible', verifyDrawer)
test('cold protected initial HTML is usable without JavaScript', verifyColdHtml)
test('native create project and issue refresh canonical reads and navigation', verifyNativeCreation)
test('all final page routes and aliases render real populated HTML with and without JavaScript', verifyReaderRoutes)
test('large dataset tabs use scoped native URLs and survive reload and history', verifyDatasetNavigation)
test(
  'two real memberships require native selection and preserve workspace across mutation and navigation',
  verifyWorkspaceSelection,
)
