import { WorkerEnvironment } from '@alchemy.run/cloudflare/Workers'
import { Data, DateTime, Iterable, Option, Predicate, Effect } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { handleApiBinaryRequest } from '#core/api/files.ts'
import { makeApiRateLimitHandlers } from '#core/api/rate-limit.ts'
import type { CoreShape } from '#core/contract.ts'
import type { CoreEnvironment } from '#core/environment.ts'
import { handleCoreFileRequest } from '#core/files.ts'
import type { WebCoreRpcShape } from '#core/web/operations.ts'
import { makeCoreHandlersWithEnvironment } from '#core/worker.ts'
import { parseStoredJson } from '#tests/kv-json.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import type { Env } from '@/request.ts'
import { promiseOperation } from '@/test/promise-operation.ts'

export type TestEnvironment = CoreEnvironment &
  Omit<Env, 'CORE'> & {
    CORE: Env['CORE'] & {
      apiCheckRateLimit: (
        ...args: Parameters<ReturnType<typeof makeApiRateLimitHandlers<never>>['apiCheckRateLimit']>
      ) => Promise<string>
    } & { [K in keyof WebCoreRpcShape]: (...args: Parameters<WebCoreRpcShape[K]>) => Promise<string> }
  }

class UnsupportedFixtureOperation extends Data.TaggedError('UnsupportedFixtureOperation')<{ message: string }> {}

const unsupportedMultipartUpload = (): never => {
  throw new UnsupportedFixtureOperation({ message: 'Multipart R2 uploads are not exercised by this unit fixture.' })
}

const TEST_EPOCH = DateTime.makeUnsafe('1970-01-01T00:00:00.000Z')

const makeR2Object = function makeR2Object(
  key: string,
  value: { bytes: Uint8Array<ArrayBuffer>; httpMetadata?: R2HTTPMetadata },
): R2Object {
  const object = {
    key,
    size: value.bytes.byteLength,
    version: 'test',
    etag: 'test',
    httpEtag: '"test"',
    uploaded: DateTime.toDateUtc(TEST_EPOCH),
    // oxlint-disable-next-line rules/no-empty-object -- The R2Checksums host contract returns an object when no checksum was computed.
    checksums: { toJSON: () => ({}) },
    ...(Predicate.isNotNullish(value.httpMetadata) ? { httpMetadata: value.httpMetadata } : undefined),
    storageClass: 'Standard',
    writeHttpMetadata: (headers: Headers) => {
      if (isNonEmptyText(value.httpMetadata?.contentType)) {
        headers.set('content-type', value.httpMetadata.contentType)
      }
    },
  }
  // oxlint-disable-next-line typescript/no-unsafe-class-instance-assignment -- R2Object is a Workers host class without a public constructor; this unit test double implements its read surface.
  return object
}

/**
 * Unit-test storage doubles only. Worker acceptance uses actual native KV/R2 bindings.
 *
 * @returns {KVNamespace} A KV namespace with its own in-memory store.
 */
export const inMemoryKV = function inMemoryKV(): KVNamespace {
  const values = new Map<string, string>()
  return {
    get: promiseOperation((key: string, options?: string | { type?: string }) => {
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
    }),
    getWithMetadata: promiseOperation((key: string) => ({
      // oxlint-disable-next-line unicorn/no-null -- The KV host represents an absent value as null.
      value: values.get(key) ?? null,
      // oxlint-disable-next-line unicorn/no-null -- The KV host represents absent metadata as null.
      metadata: null,
      // oxlint-disable-next-line unicorn/no-null -- The KV host represents an absent cache status as null.
      cacheStatus: null,
    })),
    put: async (key: string, value: string | ArrayBuffer | ArrayBufferView | ReadableStream) => {
      const body = ArrayBuffer.isView(value)
        ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice()
        : value
      const text = Predicate.isString(body) ? body : await new Response(body).text()
      values.set(key, text)
    },
    delete: promiseOperation((key: string) => {
      values.delete(key)
    }),
    list: promiseOperation((options?: { prefix?: string }) => ({
      keys: [...values.keys()].filter((name) => name.startsWith(options?.prefix ?? '')).map((name) => ({ name })),
      list_complete: true,
      // oxlint-disable-next-line unicorn/no-null -- The KV listing has no cache status.
      cacheStatus: null,
    })),
  } as KVNamespace
}

export const inMemoryR2 = function inMemoryR2(): R2Bucket {
  const values = new Map<string, { bytes: Uint8Array<ArrayBuffer>; httpMetadata?: R2HTTPMetadata }>()
  return {
    createMultipartUpload: promiseOperation(unsupportedMultipartUpload),
    resumeMultipartUpload: unsupportedMultipartUpload,
    put: async (key: string, body: BodyInit | null, options?: { httpMetadata?: R2HTTPMetadata }) => {
      const value = {
        bytes: new Uint8Array(await new Response(body).arrayBuffer()),
        httpMetadata: options?.httpMetadata,
      }
      values.set(key, value)
      return makeR2Object(key, value)
    },
    get: promiseOperation((key: string) => {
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
    }),
    head: promiseOperation((key: string) => {
      const value = values.get(key)
      // oxlint-disable-next-line unicorn/no-null -- R2 head returns null for an absent object.
      return value ? makeR2Object(key, value) : null
    }),
    delete: promiseOperation((keys: string | string[]) => {
      Iterable.forEach(Predicate.isString(keys) ? [keys] : keys, (key) => {
        values.delete(key)
      })
    }),
    list: promiseOperation((options?: { prefix?: string }) => ({
      objects: [...values.entries()]
        .filter(([key]) => key.startsWith(options?.prefix ?? ''))
        .map(([key, value]) => makeR2Object(key, value)),
      truncated: false,
      delimitedPrefixes: [],
    })),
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
  const makeHandlers = makeCoreHandlersWithEnvironment(Effect.sync(readEnvironment))
  const bindWebMethod = function bindWebMethod<Args extends unknown[]>(
    select: (handlers: CoreShape) => (...args: Args) => Effect.Effect<string, never, WorkerEnvironment>,
  ): (...args: Args) => Promise<string> {
    return async (...args: Args) => {
      const invocation = Effect.flatMap(makeHandlers, (handlers) => select(handlers)(...args))
      // oxlint-disable-next-line rules/no-effect-provide -- Resolve each in-process Core RPC with the fixture's current Worker bindings.
      return runTestEffect(Effect.provideService(invocation, WorkerEnvironment, readEnvironment()))
    }
  }

  return {
    webSettingsGroups: bindWebMethod((handlers) => handlers.webSettingsGroups),
    webSettingsTokens: bindWebMethod((handlers) => handlers.webSettingsTokens),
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
      const response = handleApiBinaryRequest(request, environment).pipe(
        Effect.flatMap((matched) => (matched ? Effect.succeed(matched) : handleCoreFileRequest(request, environment))),
      )
      return runTestEffect(response, { signal: request.signal })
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
  overrides?: Partial<TestEnvironment>,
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
    CORE: overrides?.CORE ?? makeTestCore(() => result),
  }
  return result
}
