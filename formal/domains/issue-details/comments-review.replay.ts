import { Exit, Predicate, Schema, String } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { env } from '#api/test/fixture-api.ts'
import {
  authHeaders,
  seedGroupGrant,
  seedIssue,
  seedMember,
  seedProject,
  seedToken,
  seedUser,
  seedWorkspaceRoles,
} from '#api/test/helpers.ts'
import { requestOptionsWithBody } from '#api/test/native-fetch.ts'
import { IdResponse, readNativeJson } from '#api/test/response-json.ts'
import { resetRateLimitAndFetch as fetchNativeApi } from '#api/test/wiki-api-fixture.ts'
import { HTTP_CREATED, HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_NO_CONTENT, HTTP_OK } from '#contracts/http-status.ts'
import { runInOrder } from '#tests/run-effect.ts'

const CommentActor = Schema.Literals([
  'Owner',
  'Admin',
  'MemberA',
  'MemberB',
  'Viewer',
  'UngrantedMember',
  'ForeignOwner',
])
const CommentSlot = Schema.Literals(['First', 'Second'])
const CommentAuthor = Schema.Literals(['NoAuthor', 'AuthOwner', 'AuthAdmin', 'AuthMemberA', 'AuthMemberB'])
const CommentRevision = Schema.Literals(['Empty', 'Initial', 'Edited'])
const CommentOutcome = Schema.Literals(['Init', 'Created', 'Updated', 'Deleted', 'Listed', 'Forbidden', 'NotFound'])

const CommentAction = Schema.Union([
  Schema.Struct({
    name: Schema.Literals(['add', 'update', 'remove']),
    params: Schema.Struct({ actor: CommentActor, slot: CommentSlot }),
  }),
  Schema.Struct({ name: Schema.Literal('list'), params: Schema.Struct({ actor: CommentActor }) }),
])
const CommentExpect = Schema.Struct({
  firstAuthor: CommentAuthor,
  firstRev: CommentRevision,
  secondAuthor: CommentAuthor,
  secondRev: CommentRevision,
  outcome: CommentOutcome,
  lastActor: CommentActor,
})
const CommentStep = Schema.Struct({ action: CommentAction, expect: CommentExpect })
const CommentTrace = Schema.Struct({
  spec: Schema.Literal('IssueComments'),
  name: Schema.String,
  steps: Schema.Array(CommentStep),
})

const ReviewActor = Schema.Literals(['Owner', 'Member', 'Viewer', 'UngrantedMember', 'ForeignOwner'])
const AttachmentKind = Schema.Literals(['None', 'UrlLink', 'WikiRef'])
const ReviewStatus = Schema.Literals(['Unselected', 'Fixing', 'InReview', 'ChangesRequested', 'Done'])
const IssueState = Schema.Literals(['Open', 'ClosedDone', 'ClosedCancelled'])
const ReviewOutcome = Schema.Literals([
  'Init',
  'Created',
  'ForeignIsolated',
  'Deleted',
  'ReviewUpdated',
  'IssueClosed',
  'Forbidden',
  'NotFound',
])

const ReviewAction = Schema.Union([
  Schema.Struct({
    name: Schema.Literal('createLink'),
    params: Schema.Struct({ actor: ReviewActor, newKind: AttachmentKind }),
  }),
  Schema.Struct({
    name: Schema.Literal('setReview'),
    params: Schema.Struct({ actor: ReviewActor, target: ReviewStatus, ownerMatches: Schema.Boolean }),
  }),
  Schema.Struct({ name: Schema.Literal('removeAttachment'), params: Schema.Struct({ actor: ReviewActor }) }),
  Schema.Struct({ name: Schema.Literal('setArchived'), params: Schema.Struct({ isArchived: Schema.Boolean }) }),
  Schema.Struct({ name: Schema.Literal('closeIssue'), params: Schema.Struct({ closeAsDone: Schema.Boolean }) }),
])
const ReviewExpect = Schema.Struct({
  archived: Schema.Boolean,
  issueState: IssueState,
  kind: AttachmentKind,
  reviewStatus: ReviewStatus,
  outcome: ReviewOutcome,
  lastActor: ReviewActor,
})
const ReviewStep = Schema.Struct({ action: ReviewAction, expect: ReviewExpect })
const ReviewTrace = Schema.Struct({
  spec: Schema.Literal('IssueAttachmentsReview'),
  name: Schema.String,
  steps: Schema.Array(ReviewStep),
})

const CommentListSchema = Schema.Array(
  Schema.Struct({ id: Schema.String, body: Schema.String, author_id: Schema.String }),
)

const decodeCommentTrace = Schema.decodeExit(Schema.fromJsonString(CommentTrace))
const decodeReviewTrace = Schema.decodeExit(Schema.fromJsonString(ReviewTrace))

const rawTraces = import.meta.glob<string>('./*.traces.tmp.ndjson', {
  eager: true,
  import: 'default',
  query: '?raw',
})

const parseLines = <A>(filename: string, decode: (input: string) => Exit.Exit<A, unknown>): A[] => {
  const raw = rawTraces[`./${filename}`]
  assert(Predicate.isString(raw), `Missing trace oracle ${filename}`)
  const lines = raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => String.isNonEmpty(line))
  return lines.map((line) => {
    const exit = decode(line)
    assert(Exit.isSuccess(exit), `Invalid trace row in ${filename}`)
    return exit.value
  })
}

const api = 'http://localhost/api'
const missingId = '00000000-0000-4000-8000-000000000099'
const emptyCount = 0
const oneItem = 1
const twoItems = 2

const reviewWireStatus: Record<typeof ReviewStatus.Type, string | undefined> = {
  Unselected: undefined,
  Fixing: 'fixing',
  InReview: 'in_review',
  ChangesRequested: 'changes_requested',
  Done: 'done',
}

const commentHttpStatus: Record<typeof CommentOutcome.Type, number> = {
  Init: HTTP_OK,
  Created: HTTP_CREATED,
  Updated: HTTP_OK,
  Deleted: HTTP_OK,
  Listed: HTTP_OK,
  Forbidden: HTTP_FORBIDDEN,
  NotFound: HTTP_NOT_FOUND,
}

const reviewHttpStatus: Record<typeof ReviewOutcome.Type, number> = {
  Init: HTTP_OK,
  Created: HTTP_CREATED,
  ForeignIsolated: HTTP_CREATED,
  Deleted: HTTP_NO_CONTENT,
  ReviewUpdated: HTTP_OK,
  IssueClosed: HTTP_OK,
  Forbidden: HTTP_FORBIDDEN,
  NotFound: HTTP_NOT_FOUND,
}

type CommentHeaders = Record<typeof CommentActor.Type, ReturnType<typeof authHeaders>>
type ReviewHeaders = Record<typeof ReviewActor.Type, ReturnType<typeof authHeaders>>
type SlotIds = Record<typeof CommentSlot.Type, string | undefined>

const setupCommentsFixture = async (): Promise<{ headers: CommentHeaders; issueId: string }> => {
  const { workspace, owner, member, viewer } = await seedWorkspaceRoles()
  const foreign = await seedWorkspaceRoles()
  const admin = await seedUser(`admin-cmt-${workspace.slug}@example.com`)
  const memberB = await seedUser(`memberb-cmt-${workspace.slug}@example.com`)
  const ungranted = await seedUser(`ungranted-cmt-${workspace.slug}@example.com`)
  await Promise.all([
    seedMember(workspace.id, admin.id, 'admin'),
    seedMember(workspace.id, memberB.id, 'member'),
    seedMember(workspace.id, ungranted.id, 'member'),
  ])
  const project = await seedProject(workspace.id)
  await Promise.all([
    seedGroupGrant(workspace.id, member.user.id, project.id, 'member'),
    seedGroupGrant(workspace.id, memberB.id, project.id, 'member'),
    seedGroupGrant(workspace.id, viewer.user.id, project.id, 'viewer'),
  ])
  const issue = await seedIssue(workspace.id, project.id, owner.user.id, { title: 'Comment target' })
  const [adminToken, memberBToken, ungrantedToken] = await Promise.all([
    seedToken(workspace.id, admin.id),
    seedToken(workspace.id, memberB.id),
    seedToken(workspace.id, ungranted.id),
  ])
  const headers: CommentHeaders = {
    Owner: authHeaders(owner.token, workspace.slug),
    Admin: authHeaders(adminToken, workspace.slug),
    MemberA: authHeaders(member.token, workspace.slug),
    MemberB: authHeaders(memberBToken, workspace.slug),
    Viewer: authHeaders(viewer.token, workspace.slug),
    UngrantedMember: authHeaders(ungrantedToken, workspace.slug),
    ForeignOwner: authHeaders(foreign.owner.token, foreign.workspace.slug),
  }
  return { headers, issueId: issue.id }
}

const assertPersistedComments = async (
  ctx: { issueId: string; ownerHeaders: ReturnType<typeof authHeaders>; slotIds: SlotIds },
  expected: (typeof CommentStep.Type)['expect'],
): Promise<void> => {
  const res = await fetchNativeApi(`${api}/issues/${ctx.issueId}/comments`, { headers: ctx.ownerHeaders })
  expect(res.status).toBe(HTTP_OK)
  const rows = await readNativeJson(res, CommentListSchema)
  const firstRow = rows.find((row) => row.id === ctx.slotIds.First)
  const secondRow = rows.find((row) => row.id === ctx.slotIds.Second)
  expect(Predicate.isNotNullish(firstRow)).toBe(expected.firstRev !== 'Empty')
  expect(Predicate.isNotNullish(secondRow)).toBe(expected.secondRev !== 'Empty')
  if (expected.firstRev !== 'Empty') {
    expect(firstRow?.body).toBe(`${expected.firstRev} First`)
  }
  if (expected.secondRev !== 'Empty') {
    expect(secondRow?.body).toBe(`${expected.secondRev} Second`)
  }
}

const verifyListedComments = async (
  ctx: { issueId: string; slotIds: SlotIds },
  actorHeaders: ReturnType<typeof authHeaders>,
  expected: typeof CommentExpect.Type,
): Promise<void> => {
  const res = await fetchNativeApi(`${api}/issues/${ctx.issueId}/comments`, { headers: actorHeaders })
  expect(res.status).toBe(commentHttpStatus[expected.outcome])
  if (expected.outcome !== 'Listed') {
    return
  }
  const rows = await readNativeJson(res, CommentListSchema)
  const count =
    (expected.firstRev === 'Empty' ? emptyCount : oneItem) + (expected.secondRev === 'Empty' ? emptyCount : oneItem)
  expect(rows).toHaveLength(count)
  if (count === twoItems) {
    expect([rows[0]?.id, rows[1]?.id]).toStrictEqual([ctx.slotIds.First, ctx.slotIds.Second])
  }
}

const executeCommentAdd = async (
  ctx: { issueId: string; slotIds: SlotIds },
  actorHeaders: ReturnType<typeof authHeaders>,
  params: { slot: typeof CommentSlot.Type; expectedOutcome: typeof CommentOutcome.Type },
): Promise<void> => {
  const body = JSON.stringify({ body: `Initial ${params.slot}` })
  const opts = requestOptionsWithBody('POST', actorHeaders, body)
  const res = await fetchNativeApi(`${api}/issues/${ctx.issueId}/comments`, opts)
  expect(res.status).toBe(commentHttpStatus[params.expectedOutcome])
  if (params.expectedOutcome === 'Created') {
    const created = await readNativeJson(res, IdResponse)
    ctx.slotIds[params.slot] = created.id
  }
}

const executeCommentAction = async (
  ctx: { issueId: string; headers: CommentHeaders; slotIds: SlotIds },
  step: typeof CommentStep.Type,
): Promise<void> => {
  const { action, expect: expected } = step
  const actorHeaders = ctx.headers[action.params.actor]
  if (action.name === 'list') {
    await verifyListedComments(ctx, actorHeaders, expected)
    return
  }
  if (action.name === 'add') {
    await executeCommentAdd(ctx, actorHeaders, { slot: action.params.slot, expectedOutcome: expected.outcome })
    return
  }
  const targetId = ctx.slotIds[action.params.slot] ?? missingId
  if (action.name === 'update') {
    const body = JSON.stringify({ body: `Edited ${action.params.slot}` })
    const opts = requestOptionsWithBody('PATCH', actorHeaders, body)
    const res = await fetchNativeApi(`${api}/issues/${ctx.issueId}/comments/${targetId}`, opts)
    expect(res.status).toBe(commentHttpStatus[expected.outcome])
    return
  }
  const res = await fetchNativeApi(`${api}/issues/${ctx.issueId}/comments/${targetId}`, {
    method: 'DELETE',
    headers: actorHeaders,
  })
  expect(res.status).toBe(commentHttpStatus[expected.outcome])
  if (expected.outcome === 'Deleted') {
    ctx.slotIds[action.params.slot] = undefined
  }
}

interface ReviewFixture {
  headers: ReviewHeaders
  issueId: string
  otherIssueId: string
  projectId: string
  wikiPageId: string
  workspaceId: string
}

const setupReviewFixture = async (): Promise<ReviewFixture> => {
  const { workspace, owner, member, viewer } = await seedWorkspaceRoles()
  const foreign = await seedWorkspaceRoles()
  const ungranted = await seedUser(`ungranted-rev-${workspace.slug}@example.com`)
  await seedMember(workspace.id, ungranted.id, 'member')
  const project = await seedProject(workspace.id)
  await Promise.all([
    seedGroupGrant(workspace.id, member.user.id, project.id, 'member'),
    seedGroupGrant(workspace.id, viewer.user.id, project.id, 'viewer'),
  ])
  const issue = await seedIssue(workspace.id, project.id, owner.user.id, { title: 'Review target issue' })
  const otherIssue = await seedIssue(workspace.id, project.id, owner.user.id, { title: 'Other issue' })
  const ownerHeaders = authHeaders(owner.token, workspace.slug)
  const wikiBody = JSON.stringify({ title: 'Linked Spec', content: 'Body', projectId: project.id })
  const wikiRes = await fetchNativeApi(`${api}/wiki`, requestOptionsWithBody('POST', ownerHeaders, wikiBody))
  expect(wikiRes.status).toBe(HTTP_CREATED)
  const wikiPage = await readNativeJson(wikiRes, IdResponse)
  const ungrantedToken = await seedToken(workspace.id, ungranted.id)
  return {
    headers: {
      Owner: ownerHeaders,
      Member: authHeaders(member.token, workspace.slug),
      Viewer: authHeaders(viewer.token, workspace.slug),
      UngrantedMember: authHeaders(ungrantedToken, workspace.slug),
      ForeignOwner: authHeaders(foreign.owner.token, foreign.workspace.slug),
    },
    issueId: issue.id,
    otherIssueId: otherIssue.id,
    projectId: project.id,
    wikiPageId: wikiPage.id,
    workspaceId: workspace.id,
  }
}

const executeReviewLifecycleAction = async (
  ctx: ReviewFixture,
  state: { attachmentId: string | undefined },
  step: typeof ReviewStep.Type,
): Promise<void> => {
  const { action, expect: expected } = step
  if (action.name === 'removeAttachment') {
    const res = await fetchNativeApi(`${api}/files/${state.attachmentId ?? missingId}`, {
      method: 'DELETE',
      headers: ctx.headers[action.params.actor],
    })
    expect(res.status).toBe(reviewHttpStatus[expected.outcome])
    if (expected.outcome === 'Deleted') {
      state.attachmentId = undefined
    }
    return
  }
  if (action.name === 'setArchived') {
    const body = JSON.stringify({ archived: action.params.isArchived })
    const opts = requestOptionsWithBody('PATCH', ctx.headers.Owner, body)
    const res = await fetchNativeApi(`${api}/projects/${ctx.projectId}`, opts)
    expect(res.status).toBe(HTTP_OK)
    return
  }
  if (action.name === 'closeIssue') {
    const status = action.params.closeAsDone ? 'done' : 'cancelled'
    const opts = requestOptionsWithBody('PATCH', ctx.headers.Owner, JSON.stringify({ status }))
    const res = await fetchNativeApi(`${api}/issues/${ctx.issueId}`, opts)
    expect(res.status).toBe(HTTP_OK)
  }
}

const executeReviewAction = async (
  ctx: ReviewFixture,
  state: { attachmentId: string | undefined },
  step: typeof ReviewStep.Type,
): Promise<void> => {
  const { action, expect: expected } = step
  if (action.name === 'createLink') {
    const payload =
      action.params.newKind === 'UrlLink'
        ? { kind: 'url', entityType: 'issue', entityId: ctx.issueId, url: 'https://example.test/doc', label: 'Doc' }
        : { kind: 'wiki_ref', entityType: 'issue', entityId: ctx.issueId, wikiPageId: ctx.wikiPageId }
    const opts = requestOptionsWithBody('POST', ctx.headers[action.params.actor], JSON.stringify(payload))
    const res = await fetchNativeApi(`${api}/files/links`, opts)
    expect(res.status).toBe(reviewHttpStatus[expected.outcome])
    if (expected.outcome === 'Created') {
      const created = await readNativeJson(res, IdResponse)
      state.attachmentId = created.id
    }
    return
  }
  if (action.name === 'setReview') {
    const reviewAction =
      action.params.target === 'Unselected'
        ? { kind: 'clear' }
        : { kind: 'set', status: reviewWireStatus[action.params.target] }
    const payload = { issueId: action.params.ownerMatches ? ctx.issueId : ctx.otherIssueId, action: reviewAction }
    const opts = requestOptionsWithBody('PATCH', ctx.headers[action.params.actor], JSON.stringify(payload))
    const res = await fetchNativeApi(`${api}/files/${state.attachmentId ?? missingId}/review-status`, opts)
    expect(res.status).toBe(reviewHttpStatus[expected.outcome])
    return
  }
  await executeReviewLifecycleAction(ctx, state, step)
}

const assertPersistedReview = async (
  ctx: ReviewFixture,
  attachmentId: string | undefined,
  expected: (typeof ReviewStep.Type)['expect'],
): Promise<void> => {
  if (!Predicate.isString(attachmentId)) {
    return
  }
  const row = await env.DB.prepare('SELECT review_status FROM attachments WHERE id = ? AND workspace_id = ?')
    .bind(attachmentId, ctx.workspaceId)
    .first<{ review_status: string | null }>()
  const expectedStatus = reviewWireStatus[expected.reviewStatus]
  if (Predicate.isNullish(expectedStatus)) {
    expect(row?.review_status).toBeNull()
  } else {
    expect(row?.review_status).toBe(expectedStatus)
  }
}

describe('IssueComments FSL conformance replay (3-Worker REST + D1)', () => {
  const traces = parseLines('comments.traces.tmp.ndjson', decodeCommentTrace)

  test.each(traces)('$name', async (trace) => {
    const { headers, issueId } = await setupCommentsFixture()
    const slotIds: SlotIds = { First: undefined, Second: undefined }
    await runInOrder(trace.steps, async (step) => {
      await executeCommentAction({ headers, issueId, slotIds }, step)
      await assertPersistedComments({ issueId, ownerHeaders: headers.Owner, slotIds }, step.expect)
    })
  })
})

describe('IssueAttachmentsReview FSL conformance replay (3-Worker REST + D1)', () => {
  const traces = parseLines('attachments-review.traces.tmp.ndjson', decodeReviewTrace)

  test.each(traces)('$name', async (trace) => {
    const ctx = await setupReviewFixture()
    const state: { attachmentId: string | undefined } = { attachmentId: undefined }
    await runInOrder(trace.steps, async (step) => {
      await executeReviewAction(ctx, state, step)
      await assertPersistedReview(ctx, state.attachmentId, step.expect)
    })
  })
})
