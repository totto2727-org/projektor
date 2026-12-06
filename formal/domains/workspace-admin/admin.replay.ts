import { Predicate } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { env } from '#api/test/fixture-api.ts'
import { authHeaders, seedMember, seedProject, seedToken, seedUser, seedWorkspace } from '#api/test/helpers.ts'
import { requestOptionsWithBody } from '#api/test/native-fetch.ts'
import { IdResponse, readNativeJson } from '#api/test/response-json.ts'
import { ensureUserProvisioned, resetProvisioningCacheForTests } from '#commands/provisioning.ts'
import { HTTP_CREATED, HTTP_NO_CONTENT, HTTP_OK } from '#contracts/http-status.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import {
  TokenCreatedResponse,
  TokenListResponse,
  apiBase,
  asHuman,
  expectHttpStatus,
  humanHeaders,
  makeEmitter,
  mapStatus,
  nativeApi,
  postJson,
  replayTimeoutMs,
  setupActors,
} from './replay-helpers.ts'
import type {
  Actor,
  ActorFixture,
  BrandUpdate,
  DeleteTarget,
  Grant,
  SessionKind,
  StepEmitter,
} from './replay-helpers.ts'

const checkTombstoneBlocksAutoProvision = async (
  ctx: ActorFixture,
  target: { id: string; email: string },
  emitter: StepEmitter,
): Promise<void> => {
  const tombstone = await env.DB.prepare(
    'SELECT removed_at FROM provisioning_removals WHERE workspace_id = ? AND user_id = ?',
  )
    .bind(ctx.workspace.id, target.id)
    .first<{ removed_at: number }>()
  expect(tombstone).not.toBeNull()

  resetProvisioningCacheForTests()
  await runTestEffect(
    ensureUserProvisioned(
      {
        ADMIN_EMAILS: '',
        AUTO_JOIN_ROLE: 'member',
        DB: env.DB,
        DEFAULT_WORKSPACE_SLUG: ctx.workspace.slug,
        KV: env.KV,
      },
      target,
    ),
  )
  const afterAuto = await env.DB.prepare('SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?')
    .bind(ctx.workspace.id, target.id)
    .first<{ role: string }>()
  expect(afterAuto).toBeNull()
  emitter.record({ name: 'autoProvision', params: {} }, 'TombstoneBlocked')
}

const assertTombstoneCleared = async (ctx: ActorFixture, targetId: string): Promise<void> => {
  const cleared = await env.DB.prepare(
    'SELECT removed_at FROM provisioning_removals WHERE workspace_id = ? AND user_id = ?',
  )
    .bind(ctx.workspace.id, targetId)
    .first<{ removed_at: number }>()
  expect(cleared).toBeNull()
  await expectHttpStatus(
    `${apiBase}/api/workspaces/${ctx.workspace.slug}`,
    { headers: ctx.headersByActor.Owner },
    HTTP_OK,
  )
}

const runMembershipScenario = async (): Promise<void> => {
  const emitter = makeEmitter('membership-role-tombstone')
  const ctx = await setupActors()
  const target = await seedUser(`target-${ctx.workspace.slug}@example.com`)
  const base = `${apiBase}/api/workspaces/${ctx.workspace.slug}/members`

  const invite = async (actor: Actor, assignAdmin: boolean): Promise<void> => {
    const res = await postJson(base, ctx.headersByActor[actor], {
      email: target.email,
      role: assignAdmin ? 'admin' : 'member',
    })
    emitter.record({ name: 'inviteMember', params: { actor, assignAdmin } }, mapStatus(res.status))
  }
  const updateRole = async (actor: Actor, promoteAdmin: boolean): Promise<void> => {
    const body = JSON.stringify({ role: promoteAdmin ? 'admin' : 'viewer' })
    const res = await nativeApi(
      `${base}/${target.id}`,
      requestOptionsWithBody('PATCH', ctx.headersByActor[actor], body),
    )
    emitter.record({ name: 'updateMemberRole', params: { actor, promoteAdmin } }, mapStatus(res.status))
  }
  const remove = async (actor: Actor, selfTarget: boolean): Promise<void> => {
    const targetId = selfTarget ? ctx.owner.id : target.id
    const res = await nativeApi(`${base}/${targetId}`, { headers: ctx.headersByActor[actor], method: 'DELETE' })
    emitter.record({ name: 'removeMember', params: { actor, selfTarget } }, mapStatus(res.status))
  }

  await invite('Ordinary', false)
  await invite('Admin', false)
  await invite('Owner', false)
  await updateRole('Admin', true)
  await updateRole('Owner', true)
  await updateRole('Owner', false)
  await remove('Owner', true)
  await remove('Admin', false)
  await remove('Owner', false)
  await checkTombstoneBlocksAutoProvision(ctx, target, emitter)
  await invite('Owner', false)
  await assertTombstoneCleared(ctx, target.id)
}

const seedTwoGroups = async (ctx: ActorFixture): Promise<{ groupA: string; groupB: string }> => {
  const base = `${apiBase}/api/workspaces/${ctx.workspace.slug}/groups`
  const resA = await postJson(base, ctx.headersByActor.Owner, { name: 'Group A' })
  expect(resA.status).toBe(HTTP_CREATED)
  const { id: groupA } = await readNativeJson(resA, IdResponse)
  const resB = await postJson(base, ctx.headersByActor.Owner, { name: 'Group B' })
  expect(resB.status).toBe(HTTP_CREATED)
  const { id: groupB } = await readNativeJson(resB, IdResponse)

  await expectHttpStatus(base, { headers: ctx.headersByActor.Owner }, HTTP_OK)
  await expectHttpStatus(`${base}/${groupA}`, { headers: ctx.headersByActor.Owner }, HTTP_OK)
  await expectHttpStatus(
    `${base}/${groupA}`,
    requestOptionsWithBody(
      'PATCH',
      ctx.headersByActor.Owner,
      JSON.stringify({ description: 'Primary', name: 'Group A' }),
    ),
    HTTP_OK,
  )
  await expectHttpStatus(
    `${apiBase}/api/workspaces/${ctx.workspace.slug}/member-groups`,
    { headers: ctx.headersByActor.Owner },
    HTTP_OK,
  )
  return { groupA, groupB }
}

const mapAccessOutcome = (status: number, wantEdit: boolean): string => {
  if (status === HTTP_CREATED || status === HTTP_OK) {
    return wantEdit ? 'ProjectEdit' : 'ProjectView'
  }
  return mapStatus(status)
}

interface GroupHarness {
  setMembership: (actor: Actor, primary: boolean, join: boolean) => Promise<void>
  setGrant: (actor: Actor, primary: boolean, level: Grant) => Promise<void>
  checkAccess: (wantEdit: boolean) => Promise<void>
}

const makeGroupHarness = (
  ctx: ActorFixture,
  ids: { groupA: string; groupB: string; projectId: string; targetId: string; targetHeaders: Record<string, string> },
  emitter: StepEmitter,
): GroupHarness => {
  const gBase = `${apiBase}/api/workspaces/${ctx.workspace.slug}/groups`
  return {
    checkAccess: async (wantEdit) => {
      const res = wantEdit
        ? await postJson(`${apiBase}/api/issues`, ids.targetHeaders, { projectId: ids.projectId, title: 'Grant check' })
        : await nativeApi(`${apiBase}/api/projects/${ids.projectId}`, { headers: ids.targetHeaders })
      emitter.record({ name: 'checkProjectAccess', params: { wantEdit } }, mapAccessOutcome(res.status, wantEdit))
    },
    setGrant: async (actor, primary, level) => {
      const gid = primary ? ids.groupA : ids.groupB
      const body = JSON.stringify({ projectId: ids.projectId, role: level === 'EditGrant' ? 'member' : 'viewer' })
      const res =
        level === 'NoGrant'
          ? await nativeApi(`${gBase}/${gid}/grants/${ids.projectId}`, {
              headers: ctx.headersByActor[actor],
              method: 'DELETE',
            })
          : await nativeApi(`${gBase}/${gid}/grants`, requestOptionsWithBody('PUT', ctx.headersByActor[actor], body))
      emitter.record({ name: 'setGroupGrant', params: { actor, level, primary } }, mapStatus(res.status))
    },
    setMembership: async (actor, primary, join) => {
      const gid = primary ? ids.groupA : ids.groupB
      const res = join
        ? await postJson(`${gBase}/${gid}/members`, ctx.headersByActor[actor], { userId: ids.targetId })
        : await nativeApi(`${gBase}/${gid}/members/${ids.targetId}`, {
            headers: ctx.headersByActor[actor],
            method: 'DELETE',
          })
      const outcome = res.status === HTTP_CREATED || res.status === HTTP_OK ? 'Accepted' : mapStatus(res.status)
      emitter.record({ name: 'setGroupMembership', params: { actor, join, primary } }, outcome)
    },
  }
}

const runGroupGrantSteps = async (harness: GroupHarness): Promise<void> => {
  await harness.setMembership('Ordinary', true, true)
  await harness.setMembership('Owner', true, true)
  await harness.setMembership('Admin', false, true)
  await harness.setGrant('Ordinary', true, 'EditGrant')
  await harness.setGrant('Owner', true, 'ViewGrant')
  await harness.setGrant('Admin', false, 'EditGrant')
  await harness.checkAccess(true)
  await harness.setGrant('Owner', false, 'ViewGrant')
  await harness.checkAccess(false)
  await harness.checkAccess(true)
  await harness.setMembership('Owner', true, false)
  await harness.setMembership('Owner', false, false)
  await harness.checkAccess(false)
}

const runGroupGrantScenario = async (): Promise<void> => {
  const emitter = makeEmitter('group-membership-and-grant-max')
  const ctx = await setupActors()
  const project = await seedProject(ctx.workspace.id, 'GRP')
  const target = await seedUser(`grp-target-${ctx.workspace.slug}@example.com`)
  const targetHeaders = authHeaders(await seedToken(ctx.workspace.id, target.id), ctx.workspace.slug)
  const { groupA, groupB } = await seedTwoGroups(ctx)
  const gBase = `${apiBase}/api/workspaces/${ctx.workspace.slug}/groups`
  const harness = makeGroupHarness(
    ctx,
    { groupA, groupB, projectId: project.id, targetHeaders, targetId: target.id },
    emitter,
  )

  await harness.setMembership('Owner', true, true)
  const invited = await postJson(`${apiBase}/api/workspaces/${ctx.workspace.slug}/members`, ctx.headersByActor.Owner, {
    email: target.email,
    role: 'member',
  })
  emitter.record({ name: 'inviteMember', params: { actor: 'Owner', assignAdmin: false } }, mapStatus(invited.status))
  await runGroupGrantSteps(harness)
  await expectHttpStatus(
    `${gBase}/${groupA}/grants/${project.id}`,
    { headers: ctx.headersByActor.Owner, method: 'DELETE' },
    HTTP_OK,
  )
  await expectHttpStatus(`${gBase}/${groupB}`, { headers: ctx.headersByActor.Owner, method: 'DELETE' }, HTTP_OK)
}

const tokenFetch = async (
  ctx: ActorFixture,
  opts: { actor: Actor; session: SessionKind; method: string; path: string; body?: unknown },
): Promise<Response> => {
  const url = `${apiBase}/api/workspaces/${ctx.workspace.slug}${opts.path}`
  const body = Predicate.isNullish(opts.body) ? undefined : JSON.stringify(opts.body)
  if (opts.session === 'HumanSession') {
    return asHuman(ctx.emailByActor[opts.actor], async () =>
      nativeApi(url, { body, headers: humanHeaders(ctx.workspace.slug), method: opts.method }),
    )
  }
  return nativeApi(url, { body, headers: ctx.headersByActor[opts.actor], method: opts.method })
}

const runTokenLifecycleScenario = async (): Promise<void> => {
  const emitter = makeEmitter('token-lifecycle-and-revocation')
  const ctx = await setupActors()
  const target = await seedUser(`tok-target-${ctx.workspace.slug}@example.com`)
  const minted = { id: '', secret: '' }

  const inv = await postJson(`${apiBase}/api/workspaces/${ctx.workspace.slug}/members`, ctx.headersByActor.Owner, {
    email: target.email,
    role: 'member',
  })
  emitter.record({ name: 'inviteMember', params: { actor: 'Owner', assignAdmin: false } }, mapStatus(inv.status))

  const mint = async (actor: Actor, session: SessionKind): Promise<void> => {
    const res = await tokenFetch(ctx, {
      actor,
      body: { name: 'ws-admin-tok', scopes: ['read'] },
      method: 'POST',
      path: '/tokens',
      session,
    })
    if (res.status === HTTP_CREATED) {
      const created = await readNativeJson(res, TokenCreatedResponse)
      expect(created.token).toMatch(/^pk_/u)
      minted.id = created.id
      minted.secret = created.token
    }
    emitter.record({ name: 'mintToken', params: { actor, session } }, mapStatus(res.status))
  }
  const list = async (actor: Actor, session: SessionKind): Promise<void> => {
    const res = await tokenFetch(ctx, { actor, method: 'GET', path: '/tokens', session })
    if (res.status === HTTP_OK) {
      const listed = await readNativeJson(res, TokenListResponse)
      expect(listed.some((item) => item.id === minted.id)).toBe(true)
      expect(JSON.stringify(listed)).not.toContain(minted.secret)
    }
    emitter.record({ name: 'listTokens', params: { actor, session } }, mapStatus(res.status))
  }
  const revoke = async (actor: Actor, session: SessionKind): Promise<void> => {
    const res = await tokenFetch(ctx, { actor, method: 'DELETE', path: `/tokens/${minted.id}`, session })
    emitter.record({ name: 'revokeToken', params: { actor, session } }, mapStatus(res.status))
  }
  const callWithMinted = async (): Promise<void> => {
    const res = await nativeApi(`${apiBase}/api/workspaces/${ctx.workspace.slug}`, {
      headers: authHeaders(minted.secret, ctx.workspace.slug),
    })
    emitter.record({ name: 'useToken', params: {} }, res.status === HTTP_OK ? 'TokenUsed' : mapStatus(res.status))
  }

  await mint('Owner', 'ApiToken')
  await mint('Ordinary', 'HumanSession')
  await mint('Owner', 'HumanSession')
  await list('Owner', 'ApiToken')
  await list('Ordinary', 'HumanSession')
  await callWithMinted()
  await revoke('Owner', 'ApiToken')
  await revoke('Owner', 'HumanSession')
  await callWithMinted()
}

const runRemovedMemberScenario = async (): Promise<void> => {
  const emitter = makeEmitter('removed-member-token-boundary')
  const ctx = await setupActors()
  const target = await seedUser(`rem-target-${ctx.workspace.slug}@example.com`)
  const inv = await postJson(`${apiBase}/api/workspaces/${ctx.workspace.slug}/members`, ctx.headersByActor.Owner, {
    email: target.email,
    role: 'member',
  })
  emitter.record({ name: 'inviteMember', params: { actor: 'Owner', assignAdmin: false } }, mapStatus(inv.status))

  const targetToken = await seedToken(ctx.workspace.id, target.id)
  emitter.record({ name: 'mintToken', params: { actor: 'Owner', session: 'HumanSession' } }, 'Created')

  const before = await nativeApi(`${apiBase}/api/workspaces/${ctx.workspace.slug}`, {
    headers: authHeaders(targetToken, ctx.workspace.slug),
  })
  emitter.record({ name: 'useToken', params: {} }, before.status === HTTP_OK ? 'TokenUsed' : mapStatus(before.status))

  const rem = await nativeApi(`${apiBase}/api/workspaces/${ctx.workspace.slug}/members/${target.id}`, {
    headers: ctx.headersByActor.Owner,
    method: 'DELETE',
  })
  emitter.record({ name: 'removeMember', params: { actor: 'Owner', selfTarget: false } }, mapStatus(rem.status))

  const after = await nativeApi(`${apiBase}/api/workspaces/${ctx.workspace.slug}`, {
    headers: authHeaders(targetToken, ctx.workspace.slug),
  })
  emitter.record({ name: 'useToken', params: {} }, after.status === HTTP_OK ? 'TokenUsed' : mapStatus(after.status))
}

const brandPayload = (mode: BrandUpdate): Record<string, unknown> => {
  if (mode === 'ConflictPatch') {
    return { clear: ['displayName'], displayName: 'Conflict' }
  }
  if (mode === 'SetCustom') {
    return { accent: '#2563eb', displayName: 'Custom Brand' }
  }
  return { clear: ['accent', 'displayName'] }
}

const verifyBrandAndWorkspaceExtras = async (ctx: ActorFixture): Promise<void> => {
  const wsUrl = `${apiBase}/api/workspaces/${ctx.workspace.slug}`
  await expectHttpStatus(`${wsUrl}/brand`, { headers: ctx.headersByActor.Ordinary }, HTTP_OK)
  const logoForm = new FormData()
  logoForm.set('file', new File(['PNG_LOGO_BYTES'], 'logo.png', { type: 'image/png' }))
  await expectHttpStatus(
    `${wsUrl}/brand/logo`,
    {
      body: logoForm,
      headers: { Authorization: ctx.headersByActor.Owner.Authorization, 'X-Workspace-Slug': ctx.workspace.slug },
      method: 'POST',
    },
    HTTP_CREATED,
  )
  await expectHttpStatus(`${wsUrl}/brand/logo`, { headers: ctx.headersByActor.Owner }, HTTP_OK)
  await expectHttpStatus(
    `${wsUrl}/brand/logo`,
    { headers: ctx.headersByActor.Owner, method: 'DELETE' },
    HTTP_NO_CONTENT,
  )
  await expectHttpStatus(
    wsUrl,
    requestOptionsWithBody('PATCH', ctx.headersByActor.Owner, JSON.stringify({ name: 'Renamed WS' })),
    HTTP_OK,
  )
  await expectHttpStatus(`${wsUrl}/mcp-info`, { headers: ctx.headersByActor.Owner }, HTTP_OK)
  await expectHttpStatus(`${apiBase}/api/workspaces`, { headers: ctx.headersByActor.Owner }, HTTP_OK)
  await asHuman(ctx.owner.email, async () =>
    expectHttpStatus(
      `${apiBase}/api/workspaces`,
      requestOptionsWithBody(
        'POST',
        humanHeaders(ctx.workspace.slug),
        JSON.stringify({ name: 'Extra WS', slug: `extra-${ctx.workspace.slug}` }),
      ),
      HTTP_CREATED,
    ),
  )
}

const resolveDeleteRequest = (
  ctx: ActorFixture,
  extra: {
    defaultSlug: string
    defaultHeaders: Record<string, string>
    emptySlug: string
    emptyHeaders: Record<string, string>
  },
  req: { actor: Actor; target: DeleteTarget },
): { url: string; headers: Record<string, string> } => {
  if (req.target === 'WrongSlug') {
    return { headers: ctx.headersByActor[req.actor], url: `${apiBase}/api/workspaces/wrong-slug-mismatch` }
  }
  if (req.target === 'DefaultWorkspace') {
    return { headers: extra.defaultHeaders, url: `${apiBase}/api/workspaces/${extra.defaultSlug}` }
  }
  if (req.target === 'ValidTarget' && req.actor === 'Owner') {
    return { headers: extra.emptyHeaders, url: `${apiBase}/api/workspaces/${extra.emptySlug}` }
  }
  return { headers: ctx.headersByActor[req.actor], url: `${apiBase}/api/workspaces/${ctx.workspace.slug}` }
}

const seedExtraDeleteWorkspaces = async (
  ctx: ActorFixture,
): Promise<{
  defaultSlug: string
  defaultHeaders: Record<string, string>
  emptySlug: string
  emptyHeaders: Record<string, string>
}> => {
  await seedProject(ctx.workspace.id, 'DEL')
  const defaultWs = await seedWorkspace('projektor')
  await seedMember(defaultWs.id, ctx.owner.id, 'owner')
  const defaultHeaders = authHeaders(await seedToken(defaultWs.id, ctx.owner.id), defaultWs.slug)
  const emptyWs = await seedWorkspace(`empty-ws-${ctx.workspace.slug}`)
  await seedMember(emptyWs.id, ctx.owner.id, 'owner')
  const emptyHeaders = authHeaders(await seedToken(emptyWs.id, ctx.owner.id), emptyWs.slug)
  return { defaultHeaders, defaultSlug: defaultWs.slug, emptyHeaders, emptySlug: emptyWs.slug }
}

const runBrandAndDeletionScenario = async (): Promise<void> => {
  const emitter = makeEmitter('brand-and-workspace-deletion')
  const ctx = await setupActors()
  const extra = await seedExtraDeleteWorkspaces(ctx)

  const patchBrand = async (actor: Actor, mode: BrandUpdate): Promise<void> => {
    const body = JSON.stringify(brandPayload(mode))
    const res = await nativeApi(
      `${apiBase}/api/workspaces/${ctx.workspace.slug}/brand`,
      requestOptionsWithBody('PATCH', ctx.headersByActor[actor], body),
    )
    emitter.record({ name: 'updateBrand', params: { actor, mode } }, mapStatus(res.status))
  }
  const deleteCase = async (actor: Actor, target: DeleteTarget): Promise<void> => {
    const { url, headers } = resolveDeleteRequest(ctx, extra, { actor, target })
    const res = await nativeApi(url, { headers, method: 'DELETE' })
    emitter.record({ name: 'deleteWorkspace', params: { actor, target } }, mapStatus(res.status))
  }

  await patchBrand('Ordinary', 'SetCustom')
  await patchBrand('Owner', 'ConflictPatch')
  await patchBrand('Admin', 'SetCustom')
  await patchBrand('Owner', 'ClearCustom')
  await verifyBrandAndWorkspaceExtras(ctx)
  await deleteCase('Admin', 'ValidTarget')
  await deleteCase('Owner', 'WrongSlug')
  await deleteCase('Owner', 'DefaultWorkspace')
  await deleteCase('Owner', 'HasProjects')
  await deleteCase('Owner', 'ValidTarget')
}

describe('workspace-admin FSL conformance replay', () => {
  test(
    'replays all 50 model-selected transitions across REST, Core, and SQLite',
    { timeout: replayTimeoutMs },
    async () => {
      expect.hasAssertions()
      await runMembershipScenario()
      await runGroupGrantScenario()
      await runTokenLifecycleScenario()
      await runRemovedMemberScenario()
      await runBrandAndDeletionScenario()
    },
  )
})
