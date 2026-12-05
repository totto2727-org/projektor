// oxlint-disable-next-line rules/no-node-imports -- Playwright's multipart upload fixture requires a Node Buffer.
import * as nodeBuffer from 'node:buffer'

import { expect } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import { Predicate } from 'effect'

import { HTTP_CREATED, HTTP_NOT_FOUND, HTTP_NO_CONTENT, HTTP_OK } from '#contracts/http-status.ts'
import { SECONDS_PER_WEEK, currentEpochSeconds } from '#contracts/time.ts'
import { runInOrder } from '#tests/run-effect.ts'

import { readAcceptanceJson } from './response-json.ts'

const FIXTURE_SUFFIX_START = 0
const FIXTURE_SUFFIX_LENGTH = 6
export const ATTACHMENT_FIXTURE_BYTES = 65_536

// oxlint-disable-next-line typescript/no-unsafe-assignment -- The Worker ambient declaration erases Node Buffer, which Playwright requires for multipart uploads.
const { Buffer }: { Buffer: BufferConstructor } = nodeBuffer

export const textAttachment = function textAttachment(
  name: string,
  content: string,
  size?: number,
): { name: string; mimeType: string; buffer: Buffer } {
  return {
    name,
    mimeType: 'text/plain',
    buffer: Predicate.isNumber(size) ? Buffer.alloc(size, content) : Buffer.from(content),
  }
}

type ReaderFixtures = Readonly<{
  epic: Readonly<{ title: string }>
  feedbackBody: string
  group: Readonly<{ name: string }>
  issue: Readonly<{ id: string; number: number; title: string }>
  project: Readonly<{ id: string; key: string; name: string; slug: string }>
  shareToken: string
  sourceId: string
  sourceName: string
  sprints: Readonly<{ status: string; name: string }[]>
  user: Readonly<{ email: string }>
  wiki: Readonly<{ slug: string; title?: string }>
}>

export const createFixtureSuffix = (): string =>
  // oxlint-disable-next-line rules/no-raw-crypto -- Synchronous fixture naming supplies unique keys before Playwright posts each record.
  globalThis.crypto.randomUUID().replaceAll('-', '').slice(FIXTURE_SUFFIX_START, FIXTURE_SUFFIX_LENGTH).toLowerCase()

const headers = { 'X-Workspace-Slug': 'projektor' }

const verifyAttachment = async (request: APIRequestContext, issueId: string, suffix: string): Promise<void> => {
  // Reciprocal file parity: both real adapters delegate to private Core.
  // This fixture does not replace the separate browser-native upload/delete flow.
  const file = textAttachment(`api-file-${suffix}.txt`, `api-web-file-${suffix}\n`, ATTACHMENT_FIXTURE_BYTES)
  const uploadedFile = await request.post('http://127.0.0.1:4392/api/files', {
    headers,
    multipart: {
      file,
      entityType: 'issue',
      entityId: issueId,
    },
  })
  expect(uploadedFile.status(), await uploadedFile.text()).toBe(HTTP_CREATED)
  const uploaded = await readAcceptanceJson(uploadedFile, 'attachment')
  expect(uploaded).toMatchObject({
    contentType: 'text/plain',
    filename: `api-file-${suffix}.txt`,
    size: ATTACHMENT_FIXTURE_BYTES,
  })
  const nativeFileUrl = `http://127.0.0.1:4393/api/files/${uploaded.id}?workspace=projektor`
  const nativeFile = await request.get(nativeFileUrl)
  expect(nativeFile.status()).toBe(HTTP_OK)
  expect(await nativeFile.body()).toEqual(file.buffer)
  expect(nativeFile.headers()['content-type']).toBe('application/octet-stream')
  expect(nativeFile.headers()['cache-control']).toBe('private, no-store')
  const deletedFile = await request.delete(`http://127.0.0.1:4392/api/files/${uploaded.id}`, { headers })
  expect(deletedFile.status()).toBe(HTTP_NO_CONTENT)
  const fileResponse = await request.get(nativeFileUrl)
  expect(fileResponse.status()).toBe(HTTP_NOT_FOUND)
}

const createReaderSprints = async (
  request: APIRequestContext,
  projectId: string,
  suffix: string,
): Promise<ReaderFixtures['sprints']> => {
  const now = currentEpochSeconds()
  const sprints: { status: string; name: string }[] = []
  await runInOrder(['planned', 'completed', 'active'], async (status): Promise<void> => {
    const name = `Reader ${status} sprint ${suffix}`
    const created = await request.post('http://127.0.0.1:4392/api/sprints', {
      data: { projectId, name, startDate: now, endDate: now + SECONDS_PER_WEEK },
      headers,
    })
    expect(created.status()).toBe(HTTP_CREATED)
    const sprint = await readAcceptanceJson(created, 'sprint')
    if (status !== 'planned') {
      const started = await request.patch(`http://127.0.0.1:4392/api/sprints/${sprint.id}`, {
        data: { status: 'active' },
        headers,
      })
      expect(started.status()).toBe(HTTP_OK)
    }
    if (status === 'completed') {
      const completed = await request.post(`http://127.0.0.1:4392/api/sprints/${sprint.id}/complete`, {
        data: {},
        headers,
      })
      expect(completed.status()).toBe(HTTP_OK)
    }
    sprints.push({ status, name })
  })
  return sprints
}

const createIssueInReaderProject = async (
  request: APIRequestContext,
  suffix: string,
): Promise<Pick<ReaderFixtures, 'user' | 'project' | 'issue'>> => {
  const sessionResponse = await request.get('http://127.0.0.1:4392/auth/me')
  expect(sessionResponse.status()).toBe(HTTP_OK)
  const { user } = await readAcceptanceJson(sessionResponse, 'session')
  const createdProject = await request.post('http://127.0.0.1:4392/api/projects', {
    data: { name: `Reader project ${suffix}`, key: `R${suffix.toUpperCase()}` },
    headers,
  })
  expect(createdProject.status(), await createdProject.text()).toBe(HTTP_CREATED)
  const project = await readAcceptanceJson(createdProject, 'project')
  const createdIssue = await request.post('http://127.0.0.1:4392/api/issues', {
    data: {
      projectId: project.id,
      title: `Reader issue ${suffix}`,
      body: 'Persisted reader body.',
      assigneeId: user.id,
    },
    headers,
  })
  expect(createdIssue.status(), await createdIssue.text()).toBe(HTTP_CREATED)
  const issue = { ...(await readAcceptanceJson(createdIssue, 'issue')), title: `Reader issue ${suffix}` }
  return { user, project, issue }
}

const createWikiAndFeedback = async (
  request: APIRequestContext,
  suffix: string,
  projectId: string,
): Promise<Pick<ReaderFixtures, 'wiki' | 'sourceName' | 'sourceId' | 'feedbackBody'>> => {
  const createdWiki = await request.post('http://127.0.0.1:4392/api/wiki', {
    data: {
      projectId,
      title: `Reader wiki ${suffix}`,
      slug: `reader-${suffix}`,
      content: 'Persisted Wiki reader body.',
    },
    headers,
  })
  expect(createdWiki.status(), await createdWiki.text()).toBe(HTTP_CREATED)
  const wiki = await readAcceptanceJson(createdWiki, 'wiki')
  const sourceName = `Reader source ${suffix}`
  const createdSource = await request.post(`http://127.0.0.1:4392/api/projects/${projectId}/feedback-sources`, {
    data: { name: sourceName },
    headers,
  })
  expect(createdSource.status()).toBe(HTTP_CREATED)
  const { id: sourceId, token: sourceToken } = await readAcceptanceJson(createdSource, 'feedbackSource')
  const feedbackBody = `Persisted feedback ${suffix}`
  // This API is the real external-submission interface, not a browser mutation substitute.
  const submittedFeedback = await request.post('http://127.0.0.1:4392/api/feedback/submit', {
    data: { body: feedbackBody, rating: 5, ratingScale: 'five_star', appVersion: 'acceptance-v1' },
    headers: { Authorization: `Bearer ${sourceToken}` },
  })
  expect(submittedFeedback.status()).toBe(HTTP_CREATED)
  return { wiki, sourceName, sourceId, feedbackBody }
}

const createReaderEpic = async (
  request: APIRequestContext,
  suffix: string,
  projectId: string,
): Promise<Pick<ReaderFixtures, 'epic'>> => {
  const typesResponse = await request.get('http://127.0.0.1:4392/api/task-types', { headers })
  expect(typesResponse.status()).toBe(HTTP_OK)
  const types = await readAcceptanceJson(typesResponse, 'taskTypes')
  const epicType = types.find((type) => type.name === 'Epic')
  expect(epicType).toBeDefined()
  const createdEpic = await request.post('http://127.0.0.1:4392/api/issues', {
    data: { projectId, title: `Reader epic ${suffix}`, typeId: epicType?.id },
    headers,
  })
  expect(createdEpic.status()).toBe(HTTP_CREATED)
  const epic = { ...(await readAcceptanceJson(createdEpic, 'issue')), title: `Reader epic ${suffix}` }
  return { epic }
}

/**
 * Read-only page fixtures use the actual local API. They do not replace native create tests.
 *
 * @param {APIRequestContext} request The request context for the local acceptance API.
 * @returns {Promise<ReaderFixtures>} The records read by the route and dataset scenarios.
 */
export const createReaderFixtures = async function createReaderFixtures(
  request: APIRequestContext,
): Promise<ReaderFixtures> {
  const suffix = createFixtureSuffix()
  const { user, project, issue } = await createIssueInReaderProject(request, suffix)
  await verifyAttachment(request, issue.id, suffix)
  const { wiki, sourceName, sourceId, feedbackBody } = await createWikiAndFeedback(request, suffix, project.id)
  const { epic } = await createReaderEpic(request, suffix, project.id)
  const createdGroup = await request.post('http://127.0.0.1:4392/api/workspaces/projektor/groups', {
    data: { name: `Reader group ${suffix}` },
    headers,
  })
  expect(createdGroup.status(), await createdGroup.text()).toBe(HTTP_CREATED)
  const group = await readAcceptanceJson(createdGroup, 'group')
  const sprints = await createReaderSprints(request, project.id, suffix)
  const createdShare = await request.post(`http://127.0.0.1:4392/api/issues/${issue.id}/share`, {
    data: {},
    headers,
  })
  expect(createdShare.status()).toBe(HTTP_CREATED)
  const { token: shareToken } = await readAcceptanceJson(createdShare, 'share')
  return {
    project,
    issue,
    wiki,
    sourceId,
    sourceName,
    shareToken,
    epic,
    group,
    user,
    sprints,
    feedbackBody,
  }
}
