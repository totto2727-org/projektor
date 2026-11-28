// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { Data, Function, Iterable } from 'effect'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, afterEach, expect, test, vi } from 'vite-plus/test'

import { REJECTED_SCRIPT_URL } from '#tests/rejected-script-url.ts'
import type * as Actions from '@/features/issues/actions.ts'
import { setAttachmentReviewStatus } from '@/features/issues/actions.ts'
import type { IssueDetailInitialData } from '@/features/issues/views/issue-detail-page.tsx'

import { IssueDetail } from './issue-detail.tsx'
import { ReviewTargetsSection } from './review-targets-section.tsx'

type Attachment = IssueDetailInitialData['attachments'][number]

class ReviewTransportError extends Data.TaggedError('ReviewTransportError')<{ message: string }> {}
const EmptySection = (): false => false

type ReviewStatus = NonNullable<Attachment['reviewStatus']>

vi.mock(import('@/features/issues/actions.ts'), () => ({
  setAttachmentReviewStatus: vi.fn<typeof Actions.setAttachmentReviewStatus>(),
  updateIssue: vi.fn<typeof Actions.updateIssue>(),
}))
vi.mock(import('./issue-detail-parts.tsx'), () => ({
  AttachmentsSection: () => <p>Full attachments</p>,
  BodySection: () => <p>Full description</p>,
  ChildIssuesSection: () => false,
  CommentsSection: () => <p>Full comments</p>,
  ParentBadge: () => false,
  RefChip: ({ issueRef }: { issueRef: string }) => <span>{issueRef}</span>,
  RelationsSection: () => <EmptySection />,
  ShareButton: () => <EmptySection />,
  SidebarPanel: () => <p>Full sidebar</p>,
  TitleSection: ({ issue }: { issue: { title: string } }) => <h1>{issue.title}</h1>,
}))

const attachment = function attachment(
  id: string,
  // oxlint-disable-next-line unicorn/no-null -- A missing review status is explicitly null in the attachment DTO.
  status: ReviewStatus | null = null,
  kind: Attachment['kind'] = 'file',
): Attachment {
  return {
    contentType: 'application/pdf',
    createdAt: 1,
    filename: `${id}.pdf`,
    id,
    kind,
    reviewStatus: status,
    size: 10,
    // oxlint-disable-next-line unicorn/no-null -- Non-URL attachments have no external URL in the DTO.
    url: kind === 'url' ? `https://example.com/${id}` : null,
    // oxlint-disable-next-line unicorn/no-null -- Non-Wiki attachments have no Wiki page in the DTO.
    wikiPage: null,
  }
}

const deliver = (refresh: () => void): void => {
  refresh()
}
const timing = {
  before: { before: deliver, after: Function.constVoid },
  after: { before: Function.constVoid, after: deliver },
}
const initialData: IssueDetailInitialData = {
  attachments: [attachment('spec', 'in_review')],
  children: [],
  comments: [],
  currentUserId: 'user',
  issue: {
    // oxlint-disable-next-line unicorn/no-null -- The issue DTO uses null for this unset field.
    assignee_id: null,
    // oxlint-disable-next-line unicorn/no-null -- The issue DTO uses null for this unset field.
    assignee_name: null,
    body: 'Full body',
    created_at: 1,
    customFields: [],
    id: 'issue',
    number: 1,
    // oxlint-disable-next-line unicorn/no-null -- The issue DTO uses null for this unset field.
    parent_id: null,
    priority: 'medium',
    project_id: 'project',
    project_key: 'PROJ',
    project_name: 'Project',
    reviewTargets: [],
    // oxlint-disable-next-line unicorn/no-null -- The issue DTO uses null for this unset field.
    sprint_id: null,
    // oxlint-disable-next-line unicorn/no-null -- The issue DTO uses null for this unset field.
    status_category: null,
    // oxlint-disable-next-line unicorn/no-null -- The issue DTO uses null for this unset field.
    status_id: null,
    // oxlint-disable-next-line unicorn/no-null -- The issue DTO uses null for this unset field.
    status_key: null,
    // oxlint-disable-next-line unicorn/no-null -- The issue DTO uses null for this unset field.
    status_name: null,
    title: 'Review this issue',
    // oxlint-disable-next-line unicorn/no-null -- The issue DTO uses null for this unset field.
    type_id: null,
    // oxlint-disable-next-line unicorn/no-null -- The issue DTO uses null for this unset field.
    type_key: null,
    // oxlint-disable-next-line unicorn/no-null -- The issue DTO uses null for this unset field.
    type_name: null,
    updated_at: 1,
  },
  links: [],
  members: [],
  // oxlint-disable-next-line unicorn/no-null -- The issue detail DTO has no parent.
  parent: null,
  reviewTargetsFocused: true,
  statuses: [],
  taskTypes: [],
}

const issueHref = '/issues/PROJ-1?workspace=workspace'
const reviewTargetsView = (attachments: Readonly<Attachment[]>, focused = false): React.JSX.Element => (
  <ReviewTargetsSection
    issueHref={issueHref}
    issueId='issue'
    workspaceSlug='workspace'
    attachments={attachments}
    focused={focused}
  />
)
const emptyView = {
  // oxlint-disable-next-line unicorn/no-null -- DOM queries return null for missing elements.
  select: null,
  // oxlint-disable-next-line unicorn/no-null -- DOM queries return null for missing elements.
  checkbox: null,
  // oxlint-disable-next-line unicorn/no-null -- DOM queries return null for missing elements.
  file: null,
  emptyHeading: true,
  emptyGuidance: true,
}
const success = { ok: true, value: { ok: true } } satisfies Awaited<ReturnType<typeof setAttachmentReviewStatus>>

const resetFixture = (): void => {
  cleanup()
  vi.resetAllMocks()
}

describe('covers issue review target controls', () => {
  afterEach(resetFixture)

  test.each(['file', 'url'] as const)('selects one %s attachment independently, starting at fixing', async (kind) => {
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof setAttachmentReviewStatus>>>()
    vi.mocked(setAttachmentReviewStatus).mockReturnValue(pending.promise)
    // oxlint-disable-next-line unicorn/no-null -- Null marks an attachment that is not selected for review.
    const first = attachment('first', null, kind)
    const second = attachment('second')
    // oxlint-disable-next-line unicorn/no-null -- Null marks an attachment that is not selected for review.
    const wiki = attachment('wiki', null, 'wiki_ref')
    const attachments = [first, second, wiki]
    const { rerender } = render(reviewTargetsView(attachments))
    fireEvent.click(screen.getByRole('checkbox', { name: 'first.pdfをレビュー対象にする' }))
    expect(setAttachmentReviewStatus).toHaveBeenCalledExactlyOnceWith({
      attachmentId: 'first',
      issueId: 'issue',
      status: 'fixing',
      workspaceSlug: 'workspace',
    })
    expect({
      first: screen.getByRole('checkbox', { name: 'first.pdfをレビュー対象にする' }),
      second: screen.getByRole('checkbox', { name: 'second.pdfをレビュー対象にする' }),
      wikiVisible: Boolean(screen.queryByRole('checkbox', { name: 'wiki.pdfをレビュー対象にする' })),
    }).toMatchObject({ first: { checked: false, disabled: true }, second: { disabled: false }, wikiVisible: false })
    await act(async () => {
      pending.resolve(success)
      await pending.promise
    })
    expect(screen.getByRole('checkbox', { name: 'first.pdfをレビュー対象にする' })).toHaveProperty('disabled', true)
    rerender(reviewTargetsView([{ ...first, reviewStatus: 'fixing' }, second, wiki]))
    expect({
      first: screen.getByRole('checkbox', { name: 'first.pdfをレビュー対象にする' }),
      status: screen.getByRole('combobox', { name: 'first.pdfのレビューステータス' }),
      second: screen.getByRole('checkbox', { name: 'second.pdfをレビュー対象にする' }),
    }).toMatchObject({ first: { checked: true }, status: { value: 'fixing' }, second: { checked: false } })
  })

  test.each(['file', 'url'] as const)(
    'unselects one %s target without removing the attachment or other targets',
    async (kind) => {
      const saved = Promise.resolve(success)
      vi.mocked(setAttachmentReviewStatus).mockReturnValue(saved)
      const first = attachment('first', 'fixing', kind)
      const second = attachment('second', 'in_review')
      const { rerender } = render(reviewTargetsView([first, second]))
      await act(async () => {
        fireEvent.click(screen.getByRole('checkbox', { name: 'first.pdfをレビュー対象にする' }))
        await saved
      })
      expect(setAttachmentReviewStatus).toHaveBeenCalledExactlyOnceWith({
        attachmentId: 'first',
        issueId: 'issue',
        // oxlint-disable-next-line unicorn/no-null -- An explicit null clears the review selection.
        status: null,
        workspaceSlug: 'workspace',
      })
      // oxlint-disable-next-line unicorn/no-null -- An explicit null clears the review selection.
      rerender(reviewTargetsView([{ ...first, reviewStatus: null }, second]))
      expect(screen.getByText('first.pdf')).toBeInstanceOf(Element)
      expect(screen.queryByRole('link', { name: 'first.pdf' })).toBeNull()
      expect(screen.getByRole('checkbox', { name: 'first.pdfをレビュー対象にする' })).toHaveProperty('checked', false)
      expect(screen.getByRole('checkbox', { name: 'second.pdfをレビュー対象にする' })).toHaveProperty('checked', true)
    },
  )
})

describe('review transitions', () => {
  afterEach(resetFixture)

  test.each([
    [
      'fixing',
      'in_review',
      { label: 'レビュー中', expected: { select: { value: 'in_review', disabled: false }, labels: 2 } },
    ],
    [
      'in_review',
      'changes_requested',
      { label: '要修正', expected: { select: { value: 'changes_requested', disabled: false }, labels: 2 } },
    ],
    ['changes_requested', 'done', { label: '完了', expected: emptyView }],
    ['in_review', 'fixing', { label: '修正中', expected: { select: { value: 'fixing', disabled: false }, labels: 2 } }],
  ] satisfies [ReviewStatus, ReviewStatus, { label: string; expected: object }][])(
    'changes %s to %s only after canonical props acknowledge it',
    async (from, to, { label, expected }) => {
      const saved = Promise.resolve(success)
      vi.mocked(setAttachmentReviewStatus).mockReturnValue(saved)
      const first = attachment('first', from)
      const { rerender } = render(reviewTargetsView([first]))
      await act(async () => {
        fireEvent.change(screen.getByRole('combobox'), { target: { value: to } })
        await saved
      })
      expect(setAttachmentReviewStatus).toHaveBeenCalledExactlyOnceWith({
        workspaceSlug: 'workspace',
        issueId: 'issue',
        attachmentId: 'first',
        status: to,
      })
      expect(screen.getByRole('combobox')).toMatchObject({ value: from, disabled: true })
      rerender(reviewTargetsView([{ ...first, reviewStatus: to }]))
      const select = screen.queryByRole('combobox')
      const view = {
        select,
        checkbox: screen.queryByRole('checkbox'),
        file: screen.queryByText('first.pdf'),
        emptyHeading: screen.queryByRole('heading', { name: 'レビュー対象 (0)' }) instanceof Element,
        emptyGuidance: screen.queryByText('表示するレビュー対象はありません。') instanceof Element,
        labels: screen.queryAllByText(label).length,
      }
      expect(view).toMatchObject(expected)
    },
  )
})

describe('concurrent review updates', () => {
  afterEach(resetFixture)

  test.each([
    ['changes_requested', 'before', 'changes_requested'],
    ['fixing', 'before', 'fixing'],
    ['changes_requested', 'after', 'fixing'],
    ['fixing', 'after', 'fixing'],
  ] satisfies [ReviewStatus, 'before' | 'after', ReviewStatus][])(
    'unlocks for canonical %s delivered %s save completion even when submitted in_review was superseded',
    async (canonicalStatus, refreshTiming, pendingStatus) => {
      const pending = Promise.withResolvers<Awaited<ReturnType<typeof setAttachmentReviewStatus>>>()
      const saved = Promise.resolve(success)
      vi.mocked(setAttachmentReviewStatus).mockReturnValueOnce(pending.promise).mockReturnValueOnce(saved)
      const first = attachment('first', 'fixing')
      const { rerender } = render(reviewTargetsView([first]))
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'in_review' } })
      const refresh = (): void => {
        rerender(reviewTargetsView([{ ...first, reviewStatus: canonicalStatus }]))
      }
      timing[refreshTiming].before(refresh)
      expect(screen.getByRole('combobox')).toMatchObject({ value: pendingStatus, disabled: true })
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'done' } })
      expect(setAttachmentReviewStatus).toHaveBeenCalledOnce()
      await act(async () => {
        pending.resolve(success)
        await pending.promise
      })
      expect(screen.getByRole('combobox')).toHaveProperty('disabled', refreshTiming === 'after')
      timing[refreshTiming].after(refresh)
      expect({ select: screen.getByRole('combobox'), status: screen.queryByRole('status') }).toMatchObject({
        select: { value: canonicalStatus, disabled: false },
        // oxlint-disable-next-line unicorn/no-null -- An explicit null clears the review selection.
        status: null,
      })
      await act(async () => {
        fireEvent.change(screen.getByRole('combobox'), { target: { value: 'in_review' } })
        await saved
      })
      const submission = { attachmentId: 'first', issueId: 'issue', status: 'in_review', workspaceSlug: 'workspace' }
      expect(vi.mocked(setAttachmentReviewStatus).mock.calls).toStrictEqual([[submission], [submission]])
    },
  )

  test('preserves canonical selection on delayed failure, while a separate target remains editable', async () => {
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof setAttachmentReviewStatus>>>()
    const saved = Promise.resolve(success)
    vi.mocked(setAttachmentReviewStatus).mockReturnValueOnce(pending.promise).mockReturnValueOnce(saved)
    const first = attachment('first', 'in_review')
    const second = attachment('second', 'fixing')
    const { rerender } = render(reviewTargetsView([first, second]))
    fireEvent.change(screen.getByRole('combobox', { name: 'first.pdfのレビューステータス' }), {
      target: { value: 'done' },
    })
    await act(async () => {
      fireEvent.change(screen.getByRole('combobox', { name: 'second.pdfのレビューステータス' }), {
        target: { value: 'in_review' },
      })
      await saved
    })
    rerender(reviewTargetsView([first, { ...second, reviewStatus: 'in_review' }]))
    await act(async () => {
      pending.resolve({ message: 'Target changed. Refresh and try again.', ok: false, status: 409 })
      await pending.promise
    })
    expect(screen.getByRole('alert').textContent).toBe('Target changed. Refresh and try again.')
    expect(screen.getByRole('combobox', { name: 'first.pdfのレビューステータス' })).toHaveProperty('value', 'in_review')
    expect(screen.getByRole('combobox', { name: 'first.pdfのレビューステータス' })).toHaveProperty('disabled', false)
    expect(screen.getByRole('combobox', { name: 'second.pdfのレビューステータス' })).toHaveProperty(
      'value',
      'in_review',
    )
    expect(setAttachmentReviewStatus).toHaveBeenCalledTimes(2)
  })

  test('handles a transport failure without exposing diagnostics or changing canonical selection', async () => {
    vi.mocked(setAttachmentReviewStatus).mockRejectedValue(
      new ReviewTransportError({ message: 'Private database diagnostics' }),
    )
    render(reviewTargetsView([attachment('first')]))
    fireEvent.click(screen.getByRole('checkbox'))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('レビューステータスを更新できませんでした。もう一度お試しください。')
    expect(screen.getByRole('checkbox')).toHaveProperty('checked', false)
    expect(screen.getByRole('checkbox')).toHaveProperty('disabled', false)
  })
})

describe('review target presentation', () => {
  afterEach(resetFixture)

  test('puts in-review targets first with deterministic ties and gives access links in the focused view', () => {
    render(
      reviewTargetsView(
        [
          attachment('z', 'fixing'),
          attachment('b', 'in_review', 'url'),
          attachment('a', 'in_review'),
          attachment('unused'),
        ],
        true,
      ),
    )
    const list = screen.getByRole('list', { name: '選択済みのレビュー対象' })
    expect(
      within(list)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toStrictEqual(['a.pdf', 'b.pdf', 'z.pdf'])
    expect({
      file: screen.getByRole('link', { name: 'a.pdf' }).getAttribute('href'),
      url: screen.getByRole('link', { name: 'b.pdf' }).getAttribute('href'),
      back: screen.getByRole('link', { name: '課題全体に戻る' }).getAttribute('href'),
    }).toStrictEqual({ file: '/api/files/a?workspace=workspace', url: 'https://example.com/b', back: issueHref })
    expect(screen.getByText('レビュー待ち: 2件')).toBeInstanceOf(Element)
    expect(screen.getByText('レビュー対象を選択 (1)').closest('details')).toHaveProperty('open', false)
  })

  test('renders a textual and colored no-review-needed indicator for mixed fixing and changes-requested targets', () => {
    expect.hasAssertions()
    render(reviewTargetsView([attachment('first', 'changes_requested'), attachment('second', 'fixing')]))
    expect(screen.getByText('現在レビューが必要な対象はありません').className).toContain('bg-success-bg')
    expect(
      within(screen.getByRole('combobox', { name: 'first.pdfのレビューステータス' })).getByRole('option', {
        name: '要修正',
      }),
    ).toBeInstanceOf(Element)
    expect(screen.getByRole('combobox', { name: 'second.pdfのレビューステータス' })).toHaveProperty('value', 'fixing')
    Iterable.forEach(
      within(screen.getByRole('list', { name: '選択済みのレビュー対象' })).getAllByRole('listitem'),
      (row) => {
        expect(within(row).getByText('レビュー不要')).toBeInstanceOf(Element)
        expect(row.className).toContain('text-text-muted')
        expect(row.className).not.toContain('border-accent')
      },
    )
    expect(screen.getByRole('link', { name: 'レビュー対象に集中' }).getAttribute('href')).toBe(
      '/issues/PROJ-1?workspace=workspace&tab=review-targets',
    )
  })

  test.each([false, true])(
    'hides done names, controls and counts, and never offers them as candidates (focused=%s)',
    (focused) => {
      render(
        reviewTargetsView(
          [
            attachment('finished-file', 'done'),
            attachment('finished-url', 'done', 'url'),
            attachment('active', 'fixing'),
            attachment('candidate'),
          ],
          focused,
        ),
      )
      expect(screen.getByRole('heading', { name: 'レビュー対象 (1)' })).toBeInstanceOf(Element)
      expect(
        ['finished-file.pdf', 'finished-url.pdf'].map((name) => ({
          name,
          listed: Boolean(screen.queryByText(name)),
          selectable: Boolean(screen.queryByRole('checkbox', { name: `${name}をレビュー対象にする` })),
        })),
      ).toStrictEqual([
        { name: 'finished-file.pdf', listed: false, selectable: false },
        { name: 'finished-url.pdf', listed: false, selectable: false },
      ])
      expect(screen.getByText('レビュー対象を選択 (1)')).toBeInstanceOf(Element)
      expect(screen.queryAllByRole('checkbox', { hidden: true })).toHaveLength(2)
    },
  )
})

describe('review links and focused view', () => {
  afterEach(resetFixture)

  test('retains React standard protection for executable URLs in browser and server rendering', () => {
    const target = { ...attachment('unsafe', 'in_review', 'url'), url: REJECTED_SCRIPT_URL }
    render(reviewTargetsView([target]))
    const link = screen.getByRole('link', { name: 'unsafe.pdf' })
    expect(link.getAttribute('href')).not.toContain('alert(1)')
    expect(link.getAttribute('href')).toContain('React has blocked')
    expect(renderToStaticMarkup(reviewTargetsView([target]))).not.toContain('alert(1)')
  })

  test('shows active-empty guidance when every selected target is completed', () => {
    render(reviewTargetsView([attachment('finished', 'done')], true))
    expect(screen.getByRole('heading', { name: 'レビュー対象 (0)' })).toBeInstanceOf(Element)
    expect(screen.getByText('表示するレビュー対象はありません。')).toBeInstanceOf(Element)
    expect(screen.queryByText('finished.pdf')).toBeNull()
    expect(screen.queryByText(/レビュー対象を選択/u)).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  test.each(['file', 'url'] as const)(
    'shows an unselected %s candidate as text with selection controls but no access link',
    (kind) => {
      // oxlint-disable-next-line unicorn/no-null -- Null marks an attachment that is not selected for review.
      render(reviewTargetsView([attachment('candidate', null, kind)]))
      const candidates = screen.getByRole('list', { name: '選択できる添付ファイルとURL' })
      expect(within(candidates).getByText('candidate.pdf').tagName).toBe('SPAN')
      expect(within(candidates).queryByRole('link')).toBeNull()
      expect(within(candidates).getByRole('checkbox', { name: 'candidate.pdfをレビュー対象にする' })).toHaveProperty(
        'checked',
        false,
      )
    },
  )

  test('distinguishes reviewing rows from fixing and changes-requested rows in the same target list', () => {
    expect.hasAssertions()
    render(
      reviewTargetsView([
        attachment('fixing', 'fixing'),
        attachment('review', 'in_review'),
        attachment('changes', 'changes_requested'),
      ]),
    )
    const rows = within(screen.getByRole('list', { name: '選択済みのレビュー対象' })).getAllByRole('listitem')
    const appearances = rows.map((row) => ({
      filename: within(row).getByText(/\.pdf$/u).textContent,
      reviewLink: Boolean(within(row).queryByRole('link', { name: 'review.pdf' })),
      accentBorder: row.className.includes('border-accent'),
      accentBackground: row.className.includes('bg-accent'),
      muted: row.className.includes('text-text-muted'),
      noReview: Boolean(within(row).queryByText('レビュー不要')),
    }))
    expect(appearances.toSorted((left, right) => left.filename.localeCompare(right.filename))).toMatchObject([
      { filename: 'changes.pdf', muted: true, accentBorder: false, noReview: true },
      { filename: 'fixing.pdf', muted: true, accentBorder: false, noReview: true },
      { filename: 'review.pdf', reviewLink: true, accentBorder: true, accentBackground: true, noReview: false },
    ])
    expect(screen.getByText('レビュー待ち: 1件')).toBeInstanceOf(Element)
  })

  test('renders focused issue context, status, access links, and back navigation on the server without full issue sections', () => {
    const html = renderToStaticMarkup(<IssueDetail workspaceSlug='workspace' initialData={initialData} />)
    const parsed = new DOMParser().parseFromString(html, 'text/html')
    expect({
      heading: parsed.querySelector('h1')?.textContent,
      options: parsed.querySelector('select')?.textContent,
      selected: parsed.querySelector('option[selected]')?.getAttribute('value'),
      file: parsed.querySelector('a[href="/api/files/spec?workspace=workspace"]')?.textContent,
      back: parsed.body.textContent.includes('課題全体に戻る'),
      fullSections: ['Full description', 'Full comments', 'Full sidebar'].filter((name) =>
        parsed.body.textContent.includes(name),
      ),
      noScript: parsed.querySelector('noscript')?.textContent.includes('JavaScript'),
    }).toStrictEqual({
      heading: 'Review this issue',
      options: '修正中レビュー中要修正完了',
      selected: 'in_review',
      file: 'spec.pdf',
      back: true,
      fullSections: [],
      noScript: true,
    })
  })
})
