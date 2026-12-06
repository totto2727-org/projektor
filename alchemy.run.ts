import * as Cloudflare from '@alchemy.run/cloudflare'
import { ALCHEMY_DEV, localState, Stack } from 'alchemy'
import { Effect, Layer } from 'effect'

import { WorkerResources } from './alchemy.ts'
import { DeploymentLayer } from './worker-environment.ts'

export const workers = WorkerResources.pipe(
  // oxlint-disable-next-line rules/no-effect-provide -- Select the deployment environment once for the Alchemy stack.
  Effect.provide(DeploymentLayer),
)

/*
 * Development stays entirely local. Production state survives ephemeral CI runners
 * in Alchemy's official encrypted Cloudflare state store, not plaintext artifacts.
 */
export const DeploymentState = Layer.unwrap(
  ALCHEMY_DEV.pipe(
    Effect.orDie,
    Effect.map((dev) => (dev ? localState() : Cloudflare.state())),
  ),
)
export default Stack(
  'projektor',
  { state: DeploymentState, providers: Cloudflare.providers() },
  workers.pipe(Effect.map(({ api, frontend }) => ({ api: api.url, frontend: frontend.url }))),
)
