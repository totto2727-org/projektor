import { Predicate } from 'effect'
import { assert, vi } from 'vite-plus/test'

import { inMemoryR2 } from '@/server/test/resources.ts'

interface StreamFixture {
  bucket: R2Bucket
  get: R2Bucket['get']
  head: R2Bucket['head']
  cancel: (reason?: unknown) => void
  buffer: () => never
}

export const streamR2Fixture = async function streamR2Fixture(input: {
  key: string
  bytes: Uint8Array
  contentType?: string
}): Promise<StreamFixture> {
  const bucket = inMemoryR2()
  await bucket.put(input.key, input.bytes, { httpMetadata: { contentType: input.contentType } })
  const readMetadata = bucket.head.bind(bucket)
  const head = vi.spyOn(bucket, 'head')
  const cancel = vi.fn<(reason?: unknown) => void>()
  const buffer = vi.fn<() => never>(() => assert.fail('A streaming file transfer must not buffer bytes'))
  const get = vi.spyOn(bucket, 'get').mockImplementation(async (key) => {
    const metadata = await readMetadata(key)
    if (Predicate.isNullish(metadata)) {
      return metadata
    }
    return Object.assign(metadata, {
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(input.bytes)
        },
        cancel,
      }),
      bodyUsed: false,
      arrayBuffer: buffer,
      blob: buffer,
      bytes: buffer,
      json: buffer,
      text: buffer,
    })
  })
  return { bucket, get, head, cancel, buffer }
}
