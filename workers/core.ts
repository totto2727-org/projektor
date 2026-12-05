import { RemovalPolicy } from 'alchemy'
import { Effect } from 'effect'

import { DeploymentEnvironment, DeploymentLayer, rateLimiterReference } from '#worker-environment'
import { deployment } from '#worker-graph'
import { Core as CoreIdentity } from '#worker-identities'

const CoreLive = CoreIdentity.make(
  Effect.gen(function* () {
    const environment = yield* DeploymentEnvironment
    return {
      name: deployment.core.name,
      main: deployment.core.main,
      compatibility: deployment.core.compatibility,
      workersDev: { enabled: false, previewsEnabled: false },
      env: { ...environment.coreEnv, RATE_LIMITER: rateLimiterReference() },
    }
  }),
  Effect.promise(async () => import('#core/worker.ts')).pipe(
    Effect.flatMap(({ makeCoreHandlers }) => makeCoreHandlers),
  ),
)

export const Core = CoreIdentity.pipe(
  Effect.provide(CoreLive),
  RemovalPolicy.retain(),
  Effect.tap((core) =>
    Effect.gen(function* () {
      const environment = yield* DeploymentEnvironment
      yield* environment.bindCore(core)
    }),
  ),
)

export default Core.pipe(Effect.provide(DeploymentLayer))
