import { describe, expect, test } from '@effect/vitest'
import { Function } from 'effect'

import { isCoreEnvironment } from './environment.ts'

const binding = (methods: Readonly<string[]>): Record<string, typeof Function.constUndefined> =>
  Object.fromEntries(methods.map((key) => [key, Function.constUndefined]))
const environment = {
  DB: binding(['prepare', 'batch', 'exec', 'withSession', 'dump']),
  KV: binding(['get', 'put', 'delete', 'list', 'getWithMetadata']),
  OAUTH_KV: binding(['get', 'put', 'delete', 'list', 'getWithMetadata']),
  R2: binding(['get', 'head', 'put', 'delete', 'list', 'createMultipartUpload', 'resumeMultipartUpload']),
  ENVIRONMENT: 'production',
  CF_ACCESS_TEAM_DOMAIN: 'team.example',
  CF_ACCESS_AUDIENCE: 'audience',
}

describe('core native environment admission', () => {
  test('admits only concrete storage capabilities and scalar configuration', () => {
    expect(isCoreEnvironment(environment)).toBe(true)
    expect(isCoreEnvironment({ ...environment, invocation: { waitUntil: Function.constVoid } })).toBe(true)
  })

  test.each([
    ['incomplete D1', { ...environment, DB: { prepare: Function.constUndefined } }],
    ['incomplete R2', { ...environment, R2: { get: Function.constUndefined } }],
    // oxlint-disable-next-line unicorn/no-null -- Native binding admission must reject an explicitly null KV binding.
    ['null KV', { ...environment, KV: null }],
    ['invalid stage', { ...environment, ENVIRONMENT: 'invalid' }],
    ['numeric storage quota', { ...environment, STORAGE_QUOTA_BYTES: 10 }],
    ['non-callable waitUntil', { ...environment, invocation: { waitUntil: 'not callable' } }],
    ['incomplete hub', { ...environment, WORKSPACE_HUB: { idFromName: Function.constUndefined } }],
    // oxlint-disable-next-line unicorn/no-null -- A null runtime environment must fail admission before reading any binding.
    ['null environment', null],
  ])('rejects %s', (_reason, input) => {
    expect(isCoreEnvironment(input)).toBe(false)
  })
})
