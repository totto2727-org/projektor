import { Data, DateTime, Iterable, Option, Predicate, Effect } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { handleApiBinaryRequest } from '#core/api/files.ts'
import { makeApiRateLimitHandlers } from '#core/api/rate-limit.ts'
import type { CoreEnvironment } from '#core/environment.ts'
import { handleCoreFileRequest } from '#core/files.ts'
import { makeWebCoreHandlers } from '#core/web/operations.ts'
import type { WebCoreRpcShape } from '#core/web/operations.ts'
import { parseStoredJson } from '#tests/kv-json.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import type { Env } from '@/request.ts'

export type TestEnvironment = CoreEnvironment &
  Omit<Env, 'CORE'> & {
    CORE: Env['CORE'] & {
      apiCheckRateLimit: (
        ...args: Parameters<ReturnType<typeof makeApiRateLimitHandlers<never>>['apiCheckRateLimit']>
      ) => Promise<string>
    } & { [K in keyof WebCoreRpcShape]: (...args: Parameters<WebCoreRpcShape[K]>) => Promise<string> }
  }

class UnsupportedFixtureOperation extends Data.TaggedError('UnsupportedFixtureOperation')<{ message: string }> {}

// oxlint-disable-next-line eslint/no-magic-numbers -- The fixture needs a stable, minimal upload timestamp.
const TEST_EPOCH = DateTime.makeUnsafe(0)

const makeR2Object = function makeR2Object(
  key: string,
  value: { bytes: Uint8Array<ArrayBuffer>; httpMetadata: R2HTTPMetadata },
): R2Object {
  return {
    key,
    size: value.bytes.byteLength,
    version: 'test',
    etag: 'test',
    httpEtag: '"test"',
    uploaded: DateTime.toDateUtc(TEST_EPOCH),
    checksums: { toJSON: () => ({}) },
    httpMetadata: value.httpMetadata,
    customMetadata: {},
    storageClass: 'Standard',
    writeHttpMetadata: (headers: Headers) => {
      if (isNonEmptyText(value.httpMetadata.contentType)) {
        headers.set('content-type', value.httpMetadata.contentType)
      }
    },
  }
}

/**
 * Unit-test storage doubles only. Worker acceptance uses actual native KV/R2 bindings.
 *
 * @returns {KVNamespace} A KV namespace with its own in-memory store.
 */
export const inMemoryKV = function inMemoryKV(): KVNamespace {
  const values = new Map<string, string>()
  return {
    // oxlint-disable-next-line typescript/require-await -- KVNamespace.get is natively Promise-based; this in-memory adapter resolves synchronously before the async boundary.
    get: async (key: string, options?: string | { type?: string }) => {
      const value = values.get(key)
      const type = Predicate.isString(options) ? options : options?.type
      if (Predicate.isNullish(value)) {
        // oxlint-disable-next-line unicorn/no-null -- KV and R2 return null when an object is absent.
        return null
      }
      if (type === 'json') {
        return parseStoredJson(value)
      }
      if (type === 'arrayBuffer') {
        return new TextEncoder().encode(value).buffer
      }
      if (type === 'stream') {
        return new Response(value).body
      }
      return value
    },
    // oxlint-disable-next-line unicorn/no-null, typescript/require-await -- KV metadata is nullable by contract; this adapter resolves its Map lookup synchronously.
    getWithMetadata: async (key: string) => ({ value: values.get(key) ?? null, metadata: null, cacheStatus: null }),
    put: async (key: string, value: string | ArrayBuffer | ArrayBufferView | ReadableStream) => {
      const body = ArrayBuffer.isView(value)
        ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice()
        : value
      const text = Predicate.isString(body) ? body : await new Response(body).text()
      values.set(key, text)
    },
    // oxlint-disable-next-line typescript/require-await -- KVNamespace.delete is Promise-based while this in-memory removal completes synchronously.
    delete: async (key: string) => {
      values.delete(key)
    },
    // oxlint-disable-next-line typescript/require-await -- KVNamespace.list is Promise-based while this in-memory listing completes synchronously.
    list: async (options?: { prefix?: string }) => ({
      keys: [...values.keys()].filter((name) => name.startsWith(options?.prefix ?? '')).map((name) => ({ name })),
      list_complete: true,
      // oxlint-disable-next-line unicorn/no-null -- The KV listing has no cache status.
      cacheStatus: null,
    }),
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The unit adapter intentionally implements only the KVNamespace methods exercised by these service tests.
  } as KVNamespace
}

export const inMemoryR2 = function inMemoryR2(): R2Bucket {
  const values = new Map<string, { bytes: Uint8Array<ArrayBuffer>; httpMetadata: R2HTTPMetadata }>()
  return {
    // oxlint-disable-next-line typescript/require-await -- R2 multipart upload is Promise-based; the test double rejects the unsupported method immediately.
    createMultipartUpload: async () => {
      throw new UnsupportedFixtureOperation({ message: 'Multipart R2 uploads are not exercised by this unit fixture.' })
    },
    resumeMultipartUpload: () => {
      throw new UnsupportedFixtureOperation({ message: 'Multipart R2 uploads are not exercised by this unit fixture.' })
    },
    put: async (key: string, body: BodyInit | null, options?: { httpMetadata?: R2HTTPMetadata }) => {
      const value = {
        bytes: new Uint8Array(await new Response(body).arrayBuffer()),
        httpMetadata: options?.httpMetadata ?? {},
      }
      values.set(key, value)
      return makeR2Object(key, value)
    },
    // oxlint-disable-next-line typescript/require-await -- R2Bucket.get is Promise-based while this in-memory lookup completes synchronously.
    get: async (key: string) => {
      const value = values.get(key)
      if (!value) {
        // oxlint-disable-next-line unicorn/no-null -- KV and R2 return null when an object is absent.
        return null
      }
      const response = new Response(value.bytes)
      return Object.assign(makeR2Object(key, value), {
        body: Option.getOrThrow(Option.fromNullishOr(response.body)),
        bodyUsed: false,
        arrayBuffer: response.arrayBuffer.bind(response),
        text: response.text.bind(response),
        json: response.json.bind(response),
        blob: response.blob.bind(response),
        bytes: async () => new Uint8Array(await response.arrayBuffer()),
      })
    },
    // oxlint-disable-next-line typescript/require-await -- R2Bucket.head is Promise-based while this in-memory lookup completes synchronously.
    head: async (key: string) => {
      const value = values.get(key)
      // oxlint-disable-next-line unicorn/no-null -- R2 head returns null for an absent object.
      return value ? makeR2Object(key, value) : null
    },
    // oxlint-disable-next-line typescript/require-await -- R2Bucket.delete is Promise-based while this in-memory removal completes synchronously.
    delete: async (keys: string | string[]) => {
      Iterable.forEach(Predicate.isString(keys) ? [keys] : keys, (key) => {
        values.delete(key)
      })
    },
    // oxlint-disable-next-line typescript/require-await -- R2Bucket.list is Promise-based while this in-memory listing completes synchronously.
    list: async (options?: { prefix?: string }) => ({
      objects: [...values.entries()]
        .filter(([key]) => key.startsWith(options?.prefix ?? ''))
        .map(([key, value]) => makeR2Object(key, value)),
      truncated: false,
      delimitedPrefixes: [],
    }),
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The unit adapter intentionally implements only the R2Bucket methods used by these service tests.
  } as R2Bucket
}

export const createTestResources = function createTestResources(): {
  kv: KVNamespace
  oauthKv: KVNamespace
  r2: R2Bucket
  KV: KVNamespace
  OAUTH_KV: KVNamespace
  R2: R2Bucket
} {
  const kv = inMemoryKV()
  const oauthKv = inMemoryKV()
  const r2 = inMemoryR2()
  return { kv, oauthKv, r2, KV: kv, OAUTH_KV: oauthKv, R2: r2 }
}

// Read the complete fixture after initialization because it owns the Core binding.
const makeTestCore = function makeTestCore(readEnvironment: () => TestEnvironment): TestEnvironment['CORE'] {
  const bindWebMethod = function bindWebMethod<Args extends unknown[]>(
    select: (handlers: WebCoreRpcShape) => (...args: Args) => Effect.Effect<string>,
  ): (...args: Args) => Promise<string> {
    return async (...args: Args) => {
      const handlers = makeWebCoreHandlers(Effect.succeed(readEnvironment()))
      return runTestEffect(select(handlers)(...args))
    }
  }

  return {
    webSettingsGroups: bindWebMethod((handlers) => handlers.webSettingsGroups),
    webSettingsTokens: bindWebMethod((handlers) => handlers.webSettingsTokens),
    webSettingsConnectors: bindWebMethod((handlers) => handlers.webSettingsConnectors),
    webSettingsMcp: bindWebMethod((handlers) => handlers.webSettingsMcp),
    webCreateGroup: bindWebMethod((handlers) => handlers.webCreateGroup),
    webUpdateGroup: bindWebMethod((handlers) => handlers.webUpdateGroup),
    webDeleteGroup: bindWebMethod((handlers) => handlers.webDeleteGroup),
    webAddGroupMember: bindWebMethod((handlers) => handlers.webAddGroupMember),
    webRemoveGroupMember: bindWebMethod((handlers) => handlers.webRemoveGroupMember),
    webSetGroupGrant: bindWebMethod((handlers) => handlers.webSetGroupGrant),
    webRemoveGroupGrant: bindWebMethod((handlers) => handlers.webRemoveGroupGrant),
    webCreateToken: bindWebMethod((handlers) => handlers.webCreateToken),
    webRevokeToken: bindWebMethod((handlers) => handlers.webRevokeToken),
    webDisconnectConnector: bindWebMethod((handlers) => handlers.webDisconnectConnector),
    apiCheckRateLimit: async (
      ...args: Parameters<ReturnType<typeof makeApiRateLimitHandlers<never>>['apiCheckRateLimit']>
    ) => {
      const rateLimit = makeApiRateLimitHandlers(Effect.succeed(readEnvironment()))
      return runTestEffect(rateLimit.apiCheckRateLimit(...args))
    },
    fetch: async (request: Request) => {
      const environment = readEnvironment()
      return (await handleApiBinaryRequest(request, environment)) ?? handleCoreFileRequest(request, environment)
    },
    browserWorkspaceBrand: bindWebMethod((handlers) => handlers.browserWorkspaceBrand),
    webFeedbackIndex: bindWebMethod((handlers) => handlers.webFeedbackIndex),
    webFeedbackDetail: bindWebMethod((handlers) => handlers.webFeedbackDetail),
    webCreateFeedbackSource: bindWebMethod((handlers) => handlers.webCreateFeedbackSource),
    webUpdateFeedbackSource: bindWebMethod((handlers) => handlers.webUpdateFeedbackSource),
    webRotateFeedbackSourceToken: bindWebMethod((handlers) => handlers.webRotateFeedbackSourceToken),
    webRevokeFeedbackSource: bindWebMethod((handlers) => handlers.webRevokeFeedbackSource),
    webUpdateFeedbackStatus: bindWebMethod((handlers) => handlers.webUpdateFeedbackStatus),
    webConvertFeedback: bindWebMethod((handlers) => handlers.webConvertFeedback),
    webBulkReviewFeedback: bindWebMethod((handlers) => handlers.webBulkReviewFeedback),
    webBulkConvertFeedback: bindWebMethod((handlers) => handlers.webBulkConvertFeedback),
    webSharedIssue: bindWebMethod((handlers) => handlers.webSharedIssue),
    webWikiPage: bindWebMethod((handlers) => handlers.webWikiPage),
    webWikiDiff: bindWebMethod((handlers) => handlers.webWikiDiff),
    webWikiDraft: bindWebMethod((handlers) => handlers.webWikiDraft),
    webCreateWikiPage: bindWebMethod((handlers) => handlers.webCreateWikiPage),
    webUpdateWikiPage: bindWebMethod((handlers) => handlers.webUpdateWikiPage),
    webPublishWikiPage: bindWebMethod((handlers) => handlers.webPublishWikiPage),
    webSaveWikiDraft: bindWebMethod((handlers) => handlers.webSaveWikiDraft),
    webDiscardWikiDraft: bindWebMethod((handlers) => handlers.webDiscardWikiDraft),
    webVerifyWikiPage: bindWebMethod((handlers) => handlers.webVerifyWikiPage),
    webDeleteWikiPage: bindWebMethod((handlers) => handlers.webDeleteWikiPage),
    webUndeleteWikiPage: bindWebMethod((handlers) => handlers.webUndeleteWikiPage),
    webRestoreWikiRevision: bindWebMethod((handlers) => handlers.webRestoreWikiRevision),
    webWikiSeed: bindWebMethod((handlers) => handlers.webWikiSeed),
    webProjectCatalog: bindWebMethod((handlers) => handlers.webProjectCatalog),
    webProjectOverview: bindWebMethod((handlers) => handlers.webProjectOverview),
    webCreateProject: bindWebMethod((handlers) => handlers.webCreateProject),
    webUpdateProject: bindWebMethod((handlers) => handlers.webUpdateProject),
    webFlowMetrics: bindWebMethod((handlers) => handlers.webFlowMetrics),
    webCodeHeatmap: bindWebMethod((handlers) => handlers.webCodeHeatmap),
    webCreateSprint: bindWebMethod((handlers) => handlers.webCreateSprint),
    webDeleteSprint: bindWebMethod((handlers) => handlers.webDeleteSprint),
    webMoveSprintIssues: bindWebMethod((handlers) => handlers.webMoveSprintIssues),
    webCreateIssue: bindWebMethod((handlers) => handlers.webCreateIssue),
    webUpdateIssue: bindWebMethod((handlers) => handlers.webUpdateIssue),
    webAddComment: bindWebMethod((handlers) => handlers.webAddComment),
    webUpdateComment: bindWebMethod((handlers) => handlers.webUpdateComment),
    webDeleteComment: bindWebMethod((handlers) => handlers.webDeleteComment),
    webCreateIssueLink: bindWebMethod((handlers) => handlers.webCreateIssueLink),
    webDeleteIssueLink: bindWebMethod((handlers) => handlers.webDeleteIssueLink),
    webCreateShareToken: bindWebMethod((handlers) => handlers.webCreateShareToken),
    webCreateLinkAttachment: bindWebMethod((handlers) => handlers.webCreateLinkAttachment),
    webDeleteStoredAttachment: bindWebMethod((handlers) => handlers.webDeleteStoredAttachment),
    webSetAttachmentReviewStatus: bindWebMethod((handlers) => handlers.webSetAttachmentReviewStatus),
    webUpdateSprint: bindWebMethod((handlers) => handlers.webUpdateSprint),
    webIssue: bindWebMethod((handlers) => handlers.webIssue),
    webIssuePage: bindWebMethod((handlers) => handlers.webIssuePage),
    webIssueSearch: bindWebMethod((handlers) => handlers.webIssueSearch),
    webIssueComments: bindWebMethod((handlers) => handlers.webIssueComments),
    webIssueLinks: bindWebMethod((handlers) => handlers.webIssueLinks),
    webIssueAttachments: bindWebMethod((handlers) => handlers.webIssueAttachments),
    webWikiAttachmentSearch: bindWebMethod((handlers) => handlers.webWikiAttachmentSearch),
    webIssueLookups: bindWebMethod((handlers) => handlers.webIssueLookups),
    webIssueMembers: bindWebMethod((handlers) => handlers.webIssueMembers),
    webSprints: bindWebMethod((handlers) => handlers.webSprints),
    webSprint: bindWebMethod((handlers) => handlers.webSprint),
    browserScope: bindWebMethod((handlers) => handlers.browserScope),
  }
}

export const testEnvironment = function testEnvironment(
  db: D1Database,
  email = 'owner@example.test',
  overrides: Partial<TestEnvironment> = {},
): TestEnvironment {
  const resources = createTestResources()
  const env: Omit<TestEnvironment, 'CORE'> = {
    KV: resources.kv,
    OAUTH_KV: resources.oauthKv,
    R2: resources.r2,
    ENVIRONMENT: 'development',
    DEV_USER_EMAIL: email,
    CF_ACCESS_TEAM_DOMAIN: '',
    CF_ACCESS_AUDIENCE: '',
    ...overrides,
    DB: db,
  }
  const result: TestEnvironment = {
    ...env,
    CORE: overrides.CORE ?? makeTestCore(() => result),
  }
  return result
}
