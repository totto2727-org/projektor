import { Data } from 'effect'
import { describe, expect, test, vi } from 'vite-plus/test'

import type { sha256Hex } from '#contracts/sha256.ts'

// Replace only the digest port. The real admission, single-flight and eviction logic runs.
const compute = vi.fn<typeof sha256Hex>()
vi.doMock(import('#contracts/sha256.ts'), () => ({ sha256Hex: compute }))
const { getWorkflow } = await import('#commands/workflow.ts')
const candidate = '0123456789ab'
class ControlledFailure extends Data.TaggedError('ControlledFailure')<{ operation: 'digest' }> {}
const readers = async (): Promise<PromiseSettledResult<Awaited<ReturnType<typeof getWorkflow>>>[]> =>
  Promise.allSettled([getWorkflow({ ifVersion: candidate }), getWorkflow()])

const counters = { rejectedInput: 0, sharingFailure: 1, retrying: 2, warm: 2 }

describe('immutable workflow digest', () => {
  test('shares a pending failure and retries, serving conditional and full responses from the same digest', async () => {
    expect.hasAssertions()
    const first = Promise.withResolvers<string>()
    const second = Promise.withResolvers<string>()
    compute.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    await expect(getWorkflow({ ifVersion: false })).rejects.toMatchObject({ kind: 'validation' })
    const rejectedInput = compute.mock.calls.length
    const failures = readers()
    const sharingFailure = compute.mock.calls.length
    first.reject(new ControlledFailure({ operation: 'digest' }))
    await expect(failures).resolves.toMatchObject([{ status: 'rejected' }, { status: 'rejected' }])
    const recovered = readers()
    const retrying = compute.mock.calls.length
    second.resolve(candidate)
    const replies = await recovered
    expect(replies).toMatchObject([
      { status: 'fulfilled', value: { unchanged: true, version: candidate } },
      { status: 'fulfilled', value: { title: 'Workflow spec', version: candidate } },
    ])
    await expect(readers()).resolves.toStrictEqual(replies)
    expect({ rejectedInput, sharingFailure, retrying, warm: compute.mock.calls.length }).toStrictEqual(counters)
  })
})
