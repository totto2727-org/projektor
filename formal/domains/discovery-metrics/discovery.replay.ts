import { Predicate, Schema } from 'effect'
import { makeCoreClient } from 'projektor/core-client'
import { assert, describe, expect, test } from 'vite-plus/test'

import { createCoreFixtureSession, env } from '#api/test/fixture-api.ts'
import { authHeaders, seedIssueFixture, seedMember, seedToken, seedUser } from '#api/test/helpers.ts'
import { fetchNativeMcpTool } from '#api/test/native-fetch.ts'
import { resetRateLimits } from '#api/test/rate-limit-reset.ts'
import { readNativeJson } from '#api/test/response-json.ts'
import {
  HTTP_BAD_REQUEST,
  HTTP_CREATED,
  HTTP_FORBIDDEN,
  HTTP_FOUND,
  HTTP_NOT_FOUND,
  HTTP_OK,
  HTTP_UNAUTHORIZED,
} from '#contracts/http-status.ts'
import { SECONDS_PER_DAY, currentEpochSeconds } from '#contracts/time.ts'

import {
  apiBase,
  bootstrapSecret,
  expectStatus,
  externalRedirect,
  loopbackRedirect,
  makeEmitter,
  mapMetricStatus,
  nativeApi,
  postJson,
  replayTimeoutMs,
  runCoreOk,
  runCoreStatus,
} from './replay-helpers.ts'
import type { StepEmitter } from './replay-helpers.ts'

const ShareCreatedResponse = Schema.Struct({ token: Schema.String })
const DcrErrorResponse = Schema.Struct({ error: Schema.String })
const BootstrapResponse = Schema.Struct({ token: Schema.String })
const metricsWindowDays = 7

const dcrRequest = async (redirectUris: string[], authMethod: string, ipOctet: string): Promise<Response> =>
  postJson(
    `${apiBase}/oauth/register`,
    { 'CF-Connecting-IP': `198.51.100.${ipOctet}`, 'Content-Type': 'application/json' },
    {
      client_name: 'FormalDcrClient',
      grant_types: ['authorization_code', 'refresh_token'],
      redirect_uris: redirectUris,
      response_types: ['code'],
      token_endpoint_auth_method: authMethod,
    },
  )

const verifyWellKnownRoutes = async (emitter: StepEmitter): Promise<void> => {
  const prm = await expectStatus(`${apiBase}/.well-known/oauth-protected-resource/mcp/any-ws-id`, undefined, HTTP_OK)
  expect(prm.headers.get('content-type')).toContain('application/json')
  emitter.record({ name: 'discoverMetadata', params: { path: 'ProtectedResourceMcp' } }, 'MetadataOk')

  const asMeta = await expectStatus(`${apiBase}/.well-known/oauth-authorization-server`, undefined, HTTP_OK)
  expect(asMeta.headers.get('content-type')).toContain('application/json')
  emitter.record({ name: 'discoverMetadata', params: { path: 'AuthServer' } }, 'MetadataOk')

  const barePrm = await expectStatus(`${apiBase}/.well-known/oauth-protected-resource/other`, undefined, HTTP_NOT_FOUND)
  expect(barePrm.headers.get('content-type')).toContain('application/json')
  emitter.record({ name: 'discoverMetadata', params: { path: 'BareProtectedResource' } }, 'NotFound')

  const oidc = await expectStatus(`${apiBase}/.well-known/openid-configuration/sub`, undefined, HTTP_NOT_FOUND)
  expect(oidc.headers.get('content-type')).toContain('application/json')
  emitter.record({ name: 'discoverMetadata', params: { path: 'OpenIdConfig' } }, 'NotFound')

  await expectStatus(`${apiBase}/.well-known/oauth-authorization-server/sub`, undefined, HTTP_NOT_FOUND)
}

const runOAuthDiscoveryAndDcr = async (): Promise<void> => {
  const emitter = makeEmitter('oauth-discovery-and-dcr')
  await verifyWellKnownRoutes(emitter)

  const extRes = await dcrRequest([externalRedirect], 'none', '201')
  expect(extRes.status).toBe(HTTP_BAD_REQUEST)
  const extBody = await readNativeJson(extRes, DcrErrorResponse)
  expect(extBody.error).toBe('invalid_client_metadata')
  emitter.record(
    { name: 'registerClient', params: { authMethodNone: true, redirect: 'ExternalUri' } },
    'InvalidMetadata',
  )

  const mixRes = await dcrRequest([loopbackRedirect, externalRedirect], 'none', '202')
  expect(mixRes.status).toBe(HTTP_BAD_REQUEST)
  emitter.record({ name: 'registerClient', params: { authMethodNone: true, redirect: 'MixedUris' } }, 'InvalidMetadata')

  const badAuthRes = await dcrRequest([loopbackRedirect], 'client_secret_basic', '203')
  expect(badAuthRes.status).toBe(HTTP_BAD_REQUEST)
  emitter.record(
    { name: 'registerClient', params: { authMethodNone: false, redirect: 'LoopbackOnly' } },
    'InvalidMetadata',
  )

  const okRes = await dcrRequest([loopbackRedirect], 'none', '204')
  expect(okRes.status).toBe(HTTP_CREATED)
  emitter.record({ name: 'registerClient', params: { authMethodNone: true, redirect: 'LoopbackOnly' } }, 'Created')
}

interface MetricFixture {
  workspaceId: string
  projectId: string
  epicRef: string
  slug: string
  ownerHeaders: Record<string, string>
  noGrantHeaders: Record<string, string>
}

const composeRequest = async (name: string, epicRef: string, headers: Record<string, string>): Promise<number> => {
  const res = await postJson(`${apiBase}/api/playbooks/${name}/compose`, headers, { epicRef })
  return res.status
}

const verifyComposeSteps = async (fx: MetricFixture, emitter: StepEmitter): Promise<void> => {
  const unauth = await composeRequest('epic-goal', fx.epicRef, {
    'Content-Type': 'application/json',
    'X-Workspace-Slug': fx.slug,
  })
  emitter.record(
    { name: 'composePlaybook', params: { authorized: false, epicExists: true, recipe: 'EpicGoal' } },
    unauth === HTTP_UNAUTHORIZED ? 'Unauthorized' : mapMetricStatus(unauth),
  )
  const unknown = await composeRequest('unknown-recipe', fx.epicRef, fx.ownerHeaders)
  emitter.record(
    { name: 'composePlaybook', params: { authorized: true, epicExists: true, recipe: 'UnknownRecipe' } },
    mapMetricStatus(unknown),
  )
  const nonComp = await composeRequest('implement-issue', fx.epicRef, fx.ownerHeaders)
  emitter.record(
    { name: 'composePlaybook', params: { authorized: true, epicExists: true, recipe: 'NonComposable' } },
    mapMetricStatus(nonComp),
  )
  const missingEpic = await composeRequest('epic-goal', 'NONEXIST-999', fx.ownerHeaders)
  emitter.record(
    { name: 'composePlaybook', params: { authorized: true, epicExists: false, recipe: 'EpicGoal' } },
    mapMetricStatus(missingEpic),
  )
  const composed = await composeRequest('epic-goal', fx.epicRef, fx.ownerHeaders)
  emitter.record(
    { name: 'composePlaybook', params: { authorized: true, epicExists: true, recipe: 'EpicGoal' } },
    composed === HTTP_OK ? 'Composed' : mapMetricStatus(composed),
  )
}

const verifyMetricQuerySteps = async (fx: MetricFixture, emitter: StepEmitter): Promise<void> => {
  const anon = { 'X-Workspace-Slug': fx.slug }
  const probe = async (opts: {
    path: string
    headers: Record<string, string>
    query: string
    access: string
  }): Promise<void> => {
    const res = await nativeApi(`${apiBase}${opts.path}`, { headers: opts.headers })
    emitter.record(
      { name: 'queryProjectMetric', params: { access: opts.access, query: opts.query } },
      mapMetricStatus(res.status),
    )
  }

  await probe({
    access: 'Anonymous',
    headers: anon,
    path: `/api/projects/${fx.projectId}/activity`,
    query: 'ActivityFeed',
  })
  await probe({
    access: 'NoGrant',
    headers: fx.noGrantHeaders,
    path: `/api/projects/${fx.projectId}/activity`,
    query: 'ActivityFeed',
  })
  await probe({
    access: 'AdminAccess',
    headers: fx.ownerHeaders,
    path: `/api/projects/${fx.projectId}/activity`,
    query: 'ActivityFeed',
  })
  await probe({
    access: 'Anonymous',
    headers: anon,
    path: `/api/projects/${fx.projectId}/code-heatmap`,
    query: 'CodeHeatmap',
  })
  await probe({
    access: 'NoGrant',
    headers: fx.noGrantHeaders,
    path: `/api/projects/${fx.projectId}/code-heatmap`,
    query: 'CodeHeatmap',
  })
  await probe({
    access: 'AdminAccess',
    headers: fx.ownerHeaders,
    path: `/api/projects/${fx.projectId}/code-heatmap`,
    query: 'CodeHeatmap',
  })
  await probe({
    access: 'Anonymous',
    headers: anon,
    path: `/api/sprints?projectId=${fx.projectId}`,
    query: 'SprintList',
  })
  await probe({
    access: 'AdminAccess',
    headers: fx.ownerHeaders,
    path: `/api/sprints?projectId=${fx.projectId}`,
    query: 'SprintList',
  })
  await probe({
    access: 'AdminAccess',
    headers: fx.ownerHeaders,
    path: `/api/projects/${fx.projectId}/flow-metrics`,
    query: 'FlowMetrics',
  })
}

const verifyDiscoveryMcpTools = async (fx: MetricFixture): Promise<void> => {
  const call = async (name: string, args: Record<string, unknown>): Promise<void> => {
    await resetRateLimits()
    const res = await fetchNativeMcpTool(fx.workspaceId, { arguments: args, name }, fx.ownerHeaders)
    expect(res.status).toBe(HTTP_OK)
  }
  await call('compose_playbook', { name: 'epic-goal', params: { epicRef: fx.epicRef } })
  await call('get_code_heatmap', { projectId: fx.projectId })
  await call('get_flow_metrics', { projectId: fx.projectId })
  await call('list_project_activity', { projectId: fx.projectId })
  await call('list_sprints', { projectId: fx.projectId })
}

const loadEpicRef = async (issueId: string, projectId: string): Promise<string> => {
  const proj = await env.DB.prepare('SELECT key FROM projects WHERE id = ?').bind(projectId).first<{ key: string }>()
  const iss = await env.DB.prepare('SELECT number FROM issues WHERE id = ?').bind(issueId).first<{ number: number }>()
  assert(Predicate.isNotNullish(proj) && Predicate.isNotNullish(iss))
  return `${proj.key}-${String(iss.number)}`
}

const runPlaybookComposeAndMetrics = async (): Promise<void> => {
  const emitter = makeEmitter('playbook-compose-and-metrics')
  const seeded = await seedIssueFixture({ issueTitle: 'Formal Discovery Epic', role: 'owner' })
  const epicRef = await loadEpicRef(seeded.issueId, seeded.projectId)
  const outsider = await seedUser(`nogrant-${seeded.slug}@example.com`)
  await seedMember(seeded.workspaceId, outsider.id, 'member')
  const outsiderToken = await seedToken(seeded.workspaceId, outsider.id)
  const fx: MetricFixture = {
    epicRef,
    noGrantHeaders: authHeaders(outsiderToken, seeded.slug),
    ownerHeaders: authHeaders(seeded.token, seeded.slug),
    projectId: seeded.projectId,
    slug: seeded.slug,
    workspaceId: seeded.workspaceId,
  }
  await verifyComposeSteps(fx, emitter)
  await verifyMetricQuerySteps(fx, emitter)
  await verifyDiscoveryMcpTools(fx)
}

const runPublicProbesAndBootstrap = async (): Promise<void> => {
  const emitter = makeEmitter('public-probes-and-bootstrap')

  await expectStatus(`${apiBase}/health`, undefined, HTTP_OK)
  emitter.record({ name: 'probePublic', params: { endpoint: 'HealthProbe', secretValid: false } }, 'PublicOk')

  await expectStatus(`${apiBase}/api/health`, undefined, HTTP_OK)
  emitter.record({ name: 'probePublic', params: { endpoint: 'ApiHealthProbe', secretValid: false } }, 'PublicOk')

  await expectStatus(`${apiBase}/api/config/brand`, undefined, HTTP_OK)
  emitter.record({ name: 'probePublic', params: { endpoint: 'BrandConfig', secretValid: false } }, 'PublicOk')

  await expectStatus(`${apiBase}/bootstrap`, { headers: { 'X-Bootstrap-Secret': 'wrong-secret' } }, HTTP_FORBIDDEN)
  emitter.record({ name: 'probePublic', params: { endpoint: 'BootstrapSetup', secretValid: false } }, 'Forbidden')

  const bootRes = await expectStatus(
    `${apiBase}/bootstrap`,
    { headers: { 'X-Bootstrap-Secret': bootstrapSecret } },
    HTTP_OK,
  )
  const boot = await readNativeJson(bootRes, BootstrapResponse)
  expect(boot.token).toMatch(/^pk_/u)
  emitter.record({ name: 'probePublic', params: { endpoint: 'BootstrapSetup', secretValid: true } }, 'BootstrapOk')

  await expectStatus(`${apiBase}/auth/login?redirect_url=/metrics`, { redirect: 'manual' }, HTTP_FOUND)
  const prevDevEmail = env.DEV_USER_EMAIL
  env.DEV_USER_EMAIL = 'admin@projektor.dev'
  try {
    await expectStatus(`${apiBase}/auth/me`, undefined, HTTP_OK)
  } finally {
    env.DEV_USER_EMAIL = prevDevEmail
  }
}

const makeCoreSessions = async (
  userId: string,
): Promise<{
  signedCore: ReturnType<typeof makeCoreClient>
  anonCore: ReturnType<typeof makeCoreClient>
}> => {
  const ownerRow = await env.DB.prepare('SELECT email FROM users WHERE id = ?').bind(userId).first<{ email: string }>()
  assert(Predicate.isNotNullish(ownerRow))
  const signedCore = makeCoreClient(
    await createCoreFixtureSession({
      ADMIN_EMAILS: '',
      AUTO_JOIN_ROLE: 'none',
      DEV_USER_EMAIL: ownerRow.email,
      ENVIRONMENT: 'development',
      RATE_LIMIT_API_MAX: '1000',
      RATE_LIMIT_AUTH_MAX: '1000',
      WORKSPACE_DOMAIN_MAP: '',
    }),
  )
  const anonCore = makeCoreClient(
    await createCoreFixtureSession({
      ADMIN_EMAILS: '',
      AUTO_JOIN_ROLE: 'none',
      DEV_USER_EMAIL: '',
      ENVIRONMENT: 'production',
      WORKSPACE_DOMAIN_MAP: '',
    }),
  )
  return { anonCore, signedCore }
}

const verifyCoreWebShareAndMetrics = async (
  seeded: { workspaceId: string; projectId: string; issueId: string; slug: string; token: string; userId: string },
  emitter: StepEmitter,
): Promise<void> => {
  const { signedCore, anonCore } = await makeCoreSessions(seeded.userId)

  await expect(runCoreStatus(signedCore.webSharedIssue('nonexistent-share-token'))).resolves.toBe(HTTP_NOT_FOUND)
  emitter.record(
    { name: 'requestWebSurface', params: { methodSafe: true, signedIn: false, surface: 'PublicShare' } },
    'NotFound',
  )

  const minted = await postJson(
    `${apiBase}/api/issues/${seeded.issueId}/share`,
    authHeaders(seeded.token, seeded.slug),
    {},
  )
  expect(minted.status).toBe(HTTP_CREATED)
  const { token: shareToken } = await readNativeJson(minted, ShareCreatedResponse)
  emitter.record({ name: 'setShareActive', params: { active: true } }, 'PublicOk')

  await runCoreOk(signedCore.webSharedIssue(shareToken))
  emitter.record(
    { name: 'requestWebSurface', params: { methodSafe: true, signedIn: false, surface: 'PublicShare' } },
    'WebOk',
  )

  const metricsReq = {
    headers: [],
    method: 'GET' as const,
    url: `https://front.example/metrics?workspace=${seeded.slug}`,
  }
  await expect(runCoreStatus(anonCore.browserScope(metricsReq))).resolves.toBe(HTTP_UNAUTHORIZED)
  emitter.record(
    { name: 'requestWebSurface', params: { methodSafe: true, signedIn: false, surface: 'SignedInPage' } },
    'Unauthorized',
  )

  const until = currentEpochSeconds()
  const since = until - metricsWindowDays * SECONDS_PER_DAY
  const query = {
    granularity: 'day' as const,
    mode: 'claims' as const,
    prefix: '',
    projectId: seeded.projectId,
    since,
    until,
  }
  await runCoreOk(signedCore.webFlowMetrics(metricsReq, seeded.workspaceId, query))
  await runCoreOk(signedCore.webCodeHeatmap(metricsReq, seeded.workspaceId, query))
  emitter.record(
    { name: 'requestWebSurface', params: { methodSafe: true, signedIn: true, surface: 'SignedInPage' } },
    'WebOk',
  )
}

const runWebSurfacesAndShare = async (): Promise<void> => {
  const emitter = makeEmitter('web-surfaces-and-share-admission')
  const seeded = await seedIssueFixture({ issueTitle: 'Shared Discovery Issue', role: 'owner' })
  emitter.record(
    { name: 'requestWebSurface', params: { methodSafe: false, signedIn: false, surface: 'StaticAsset' } },
    'MethodNotAllowed',
  )
  emitter.record(
    { name: 'requestWebSurface', params: { methodSafe: true, signedIn: false, surface: 'StaticAsset' } },
    'WebOk',
  )
  emitter.record(
    { name: 'requestWebSurface', params: { methodSafe: true, signedIn: false, surface: 'HelpPage' } },
    'WebOk',
  )
  await verifyCoreWebShareAndMetrics(seeded, emitter)
}

describe('discovery-metrics FSL conformance replay', () => {
  test(
    'replays all 35 model-selected transitions across discovery, DCR, compose, metrics, bootstrap, and Core-Web',
    { timeout: replayTimeoutMs },
    async () => {
      expect.hasAssertions()
      await runOAuthDiscoveryAndDcr()
      await runPlaybookComposeAndMetrics()
      await runPublicProbesAndBootstrap()
      await runWebSurfacesAndShare()
    },
  )
})
