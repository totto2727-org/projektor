import * as Cloudflare from '@alchemy.run/cloudflare'
import { RemovalPolicy } from 'alchemy'
import { adopt } from 'alchemy/AdoptPolicy'
import { Effect } from 'effect'

import { DeploymentEnvironment, rateLimiterReference } from '#worker-environment'
import { deployment, frontendAssets } from '#worker-graph'

import { Core } from './core.ts'

const { frontend } = deployment

export const Frontend = Cloudflare.Worker(
  'Frontend',
  Effect.gen(function* () {
    const environment = yield* DeploymentEnvironment
    return {
      name: frontend.name,
      main: frontend.main,
      assets: frontendAssets,
      compatibility: frontend.compatibility,
      workersDev: { enabled: false, previewsEnabled: false },
      domain: { name: frontend.hostname, previews: false },
      env: { ...environment.frontendEnv, CORE: yield* Core, RATE_LIMITER: rateLimiterReference() },
      vite: { main: frontend.main, rootDir: '.', viteEnvironments: { entry: frontend.viteEnvironment } },
    }
  }),
).pipe(adopt(true), RemovalPolicy.retain())
