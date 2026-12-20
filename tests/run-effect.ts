import { Effect, Iterable, Layer, ManagedRuntime } from 'effect'

import { apiCryptoLayer } from '#api/runtime-platform.ts'
import { corePlatformLayer } from '#contracts/runtime-platform.ts'

// oxlint-disable-next-line rules/no-effect-provide -- Vitest composes the shared Core and API platform layers at the test harness root.
export const testPlatformLayer = corePlatformLayer.pipe(Layer.provideMerge(apiCryptoLayer))
export type TestPlatformServices = Layer.Success<typeof testPlatformLayer>

const testPlatformRuntime = ManagedRuntime.make(testPlatformLayer)

export const runTestEffect = async <A, E>(
  program: Effect.Effect<A, E, TestPlatformServices>,
  options?: Effect.RunOptions,
): Promise<A> =>
  // oxlint-disable-next-line rules/no-effect-runtime-run -- Vitest awaits a JavaScript promise at the test boundary.
  testPlatformRuntime.runPromise(program, options)

export const waitMilliseconds = async (milliseconds: number): Promise<void> => runTestEffect(Effect.sleep(milliseconds))

export const runInOrder = async function runInOrder<Item>(
  items: globalThis.Iterable<Item>,
  step: (item: Item) => Promise<void>,
): Promise<void> {
  const sequence = Effect.forEach(items, (item) => Effect.promise(async () => step(item)), {
    concurrency: 1,
    discard: true,
  })
  await runTestEffect(sequence)
}

const FIRST_FIXTURE_INDEX = 0

/**
 * Await a fixed number of setup steps in index order.
 *
 * @param {number} count The number of steps to run.
 * @param {(index: number) => Promise<void>} step The asynchronous step for each index.
 */
export const runIndexedInOrder = async function runIndexedInOrder(
  count: number,
  step: (index: number) => Promise<void>,
): Promise<void> {
  await runInOrder(Iterable.take(Iterable.range(FIRST_FIXTURE_INDEX), count), step)
}
