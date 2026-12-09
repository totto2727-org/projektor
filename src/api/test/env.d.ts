import type NativeFixtureCore from '#tests/native-workers/core.worker.ts'
import type { ApiEnv } from '#types'

type FixtureOperations = Pick<
  NativeFixtureCore,
  | 'fixtureD1'
  | 'fixtureD1Batch'
  | 'fixtureD1Exec'
  | 'fixtureEnvironment'
  | 'fixtureKV'
  | 'fixtureR2'
  | 'fixtureLimiterCalls'
  | 'fixtureObservations'
  | 'fixtureResetObservations'
  | 'fixtureResetAuthCaches'
>

export type FixtureCore = Fetcher & {
  [Key in keyof FixtureOperations]: (
    ...args: Parameters<FixtureOperations[Key]>
  ) => Promise<Awaited<ReturnType<FixtureOperations[Key]>>>
} & {
  fixtureSession: (...args: Parameters<NativeFixtureCore['fixtureSession']>) => Promise<FixtureCore>
}

// Storage owned by Core is not on cloudflare:workers.env in the native API Worker.
declare global {
  namespace Cloudflare {
    interface Env extends Omit<ApiEnv, 'CORE'> {
      CORE: FixtureCore
    }
  }
}
