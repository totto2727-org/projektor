import { defineConfig } from 'vite-plus'

import { makeCoreFixtureConfig } from '#tests/e2e-alchemy/core.vite.config.ts'

export default defineConfig(async () =>
  makeCoreFixtureConfig('../native-workers/core.worker.ts', '../native-workers/.build'),
)
