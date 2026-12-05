import { BrowserCrypto } from '@effect/platform-browser'
import { Effect } from 'effect'
import { SecureRandom } from 'effect/crypto'
import { decodeCoreReply, makeCoreClient } from 'projektor/core-client'
import { beforeEach, describe, expect, test } from 'vite-plus/test'

import { configureCore, env } from '#api/test/fixture-api.ts'
import { CommandOkSchema } from '#core/web/command-contract.ts'
import type { BrowserCommand } from '#core/web/command-contract.ts'
import { runTestEffect, runInOrder } from '#tests/run-effect.ts'

const fixtureUuid = SecureRandom.SecureRandom.use((service) => service.uuidV4()).pipe(
  Effect.provide(BrowserCrypto.layerSecureRandom),
)

interface ReviewTargetTestContext {
  reviewFixture: {
    groupId: string
    persistedStatus: () => Promise<Record<string, unknown> | null>
    projectId: string
    proof: BrowserCommand
    update: (action: unknown, command?: BrowserCommand, owner?: string) => Promise<typeof CommandOkSchema.Type>
    workspaceId: string
  }
}

const prepareReviewTarget = async (context: ReviewTargetTestContext): Promise<void> => {
  const suffix = await runTestEffect(fixtureUuid)
  const userId = `review-user-${suffix}`
  const workspaceId = `review-workspace-${suffix}`
  const projectId = `review-project-${suffix}`
  const groupId = `review-group-${suffix}`
  const issueId = `review-issue-${suffix}`
  const attachmentId = `review-attachment-${suffix}`
  const email = `review-${suffix}@example.test`
  const slug = `review-${suffix}`
  await configureCore({ DEV_USER_EMAIL: email, DEFAULT_WORKSPACE_SLUG: slug, RATE_LIMIT_AUTH_MAX: '100' })
  await env.DB.batch([
    env.DB.prepare('INSERT INTO users (id,email,name,created_at) VALUES (?,?,?,1)').bind(userId, email, 'Reviewer'),
    env.DB.prepare('INSERT INTO workspaces (id,name,slug,created_at) VALUES (?,?,?,1)').bind(
      workspaceId,
      'Review',
      slug,
    ),
    env.DB.prepare("INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES (?,?,'member',1)").bind(
      workspaceId,
      userId,
    ),
    env.DB.prepare(
      "INSERT INTO projects (id,workspace_id,name,key,created_at,updated_at) VALUES (?,?,'Review','REV',1,1)",
    ).bind(projectId, workspaceId),
    env.DB.prepare("INSERT INTO user_groups (id,workspace_id,name,created_at) VALUES (?,?,'Review',1)").bind(
      groupId,
      workspaceId,
    ),
    env.DB.prepare('INSERT INTO user_group_members (group_id,user_id,added_by,added_at) VALUES (?,?,?,1)').bind(
      groupId,
      userId,
      userId,
    ),
    env.DB.prepare("INSERT INTO group_project_grants (group_id,project_id,role) VALUES (?,?,'member')").bind(
      groupId,
      projectId,
    ),
    env.DB.prepare(
      "INSERT INTO issues (id,workspace_id,project_id,number,title,status,priority,created_by_id,created_at,updated_at) VALUES (?,?,?,1,'Review issue','backlog','medium',?,1,1)",
    ).bind(issueId, workspaceId, projectId, userId),
    env.DB.prepare(
      "INSERT INTO attachments (id,workspace_id,kind,r2_key,filename,content_type,size,url,entity_type,entity_id,created_by_id,created_at) VALUES (?,?,'url','','Design','',0,'https://example.test','issue',?,?,1)",
    ).bind(attachmentId, workspaceId, issueId, userId),
  ])
  const proof: BrowserCommand = {
    workspaceSlug: slug,
    request: {
      url: 'https://front.test/_effront/query',
      method: 'POST',
      headers: [['origin', 'https://front.test']],
    },
  }
  context.reviewFixture = {
    groupId,
    async persistedStatus() {
      return env.DB.prepare('SELECT review_status FROM attachments WHERE id = ? AND workspace_id = ?')
        .bind(attachmentId, workspaceId)
        .first()
    },
    projectId,
    proof,
    async update(action, command = proof, owner = issueId) {
      const client = makeCoreClient(Reflect.get(env, 'CORE'))
      return runTestEffect(
        decodeCoreReply(
          CommandOkSchema,
          client.webSetAttachmentReviewStatus(command, {
            issueId: owner,
            attachmentId,
            action,
          }),
        ),
      )
    },
    workspaceId,
  }
}

const expectNoReviewSelection = async (
  read: ReviewTargetTestContext['reviewFixture']['persistedStatus'],
): Promise<void> => {
  // oxlint-disable-next-line unicorn/no-null -- Verify the exact D1 row for an unselected attachment, including its nullable column.
  await expect(read()).resolves.toStrictEqual({ review_status: null })
}

describe('native named review target browser command', () => {
  beforeEach<ReviewTargetTestContext>(prepareReviewTarget)

  test<ReviewTargetTestContext>('persists explicit review set and clear transitions across the actual Core service binding', async ({
    reviewFixture: { persistedStatus, update },
  }) => {
    expect.hasAssertions()
    await expectNoReviewSelection(persistedStatus)
    await runInOrder(['fixing', 'in_review', 'changes_requested', 'done'], async (status): Promise<void> => {
      await expect(update({ kind: 'set', status })).resolves.toStrictEqual({ ok: true })
      await expect(persistedStatus()).resolves.toStrictEqual({ review_status: status })
    })
    await expect(update({ kind: 'clear' })).resolves.toStrictEqual({ ok: true })
    await expectNoReviewSelection(persistedStatus)
  })

  test<ReviewTargetTestContext>('rejects cross-origin native commands without writing', async ({
    reviewFixture: { persistedStatus, proof, update },
  }) => {
    await expect(
      update(
        { kind: 'set', status: 'fixing' },
        { ...proof, request: { ...proof.request, headers: [['origin', 'https://evil.test']] } },
      ),
    ).rejects.toMatchObject({ status: 403 })
    await expectNoReviewSelection(persistedStatus)
  })

  test<ReviewTargetTestContext>('rejects malformed statuses and issue ownership mismatches safely', async ({
    reviewFixture: { persistedStatus, proof, update },
  }) => {
    await expect(update({ kind: 'set', status: 'invalid' })).rejects.toMatchObject({ status: 400, kind: 'validation' })
    await expect(update({ kind: 'set', status: 'fixing' }, proof, 'missing-issue')).rejects.toMatchObject({
      status: 404,
    })
    await expectNoReviewSelection(persistedStatus)
  })

  test<ReviewTargetTestContext>('rechecks viewer and revoked project grants in the native Core invocation', async ({
    reviewFixture: { groupId, persistedStatus, update },
  }) => {
    await env.DB.prepare("UPDATE group_project_grants SET role = 'viewer' WHERE group_id = ?").bind(groupId).run()
    await expect(update({ kind: 'set', status: 'fixing' })).rejects.toMatchObject({ status: 403 })
    await env.DB.prepare('DELETE FROM group_project_grants WHERE group_id = ?').bind(groupId).run()
    await expect(update({ kind: 'set', status: 'fixing' })).rejects.toMatchObject({ status: 404 })
    await expectNoReviewSelection(persistedStatus)
  })

  test<ReviewTargetTestContext>('rejects archived projects while preserving the selected status', async ({
    reviewFixture: { persistedStatus, projectId, update },
  }) => {
    await update({ kind: 'set', status: 'fixing' })
    await env.DB.prepare('UPDATE projects SET archived_at = 2 WHERE id = ?').bind(projectId).run()
    await expect(update({ kind: 'set', status: 'done' })).rejects.toMatchObject({ status: 404 })
    await expect(persistedStatus()).resolves.toStrictEqual({ review_status: 'fixing' })
  })

  test<ReviewTargetTestContext>('requires current workspace membership on every native command', async ({
    reviewFixture: { persistedStatus, update, workspaceId },
  }) => {
    await env.DB.prepare('DELETE FROM workspace_members WHERE workspace_id = ?').bind(workspaceId).run()
    await expect(update({ kind: 'set', status: 'fixing' })).rejects.toMatchObject({ status: 403 })
    await expectNoReviewSelection(persistedStatus)
  })
})
