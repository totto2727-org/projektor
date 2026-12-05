import { defineConfig, devices } from '@playwright/test'

import { hostPaths, repositoryRoot } from './host-paths.ts'

const coreConfig = hostPaths.join(import.meta.dirname, 'core.vite.config.ts')
const apiConfig = hostPaths.join(import.meta.dirname, 'api.vite.config.ts')
const frontendConfig = hostPaths.join(import.meta.dirname, 'vite.config.ts')
/*
 * One workerd hosts three actual user Workers. Only private Core has D1.
 * Every run gets fresh disk storage. No second process opens its SQLite file.
 * Keep historical ignored failure/report evidence intact when Playwright cleans outputs.
 * Worker processes re-evaluate this config, so inherit the runner's ID rather
 * than splitting their screenshots and audits into independent directories.
 */
// oxlint-disable-next-line node/no-process-env -- Playwright forks workers after config load and inherits this run ID.
const e2eEnvironment = process.env
// oxlint-disable-next-line rules/no-raw-crypto -- Playwright assigns the run directory synchronously before it forks workers.
e2eEnvironment.PROJEKTOR_E2E_RUN_ID ??= crypto.randomUUID()
const runId = e2eEnvironment.PROJEKTOR_E2E_RUN_ID
const runDirectory = hostPaths.join(import.meta.dirname, '.runtime', runId)
const storageDirectory = hostPaths.join(runDirectory, 'storage')

// oxlint-disable-next-line import/no-default-export -- Playwright loads its configuration from the default export.
export default defineConfig({
  testDir: import.meta.dirname,
  testMatch: '*.e2e.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  outputDir: hostPaths.join(runDirectory, 'test-results'),
  reporter: [
    ['list'],
    [
      'html',
      {
        outputFolder: hostPaths.join(runDirectory, 'playwright-report'),
        open: 'never',
      },
    ],
  ],
  use: {
    baseURL: 'http://127.0.0.1:4393',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } },
    },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    command: `vp build --config "${coreConfig}" && vp build --config "${apiConfig}" && vp build --config "${frontendConfig}" && vp preview --config "${frontendConfig}" --host 127.0.0.1 --port 4393 --strictPort`,
    env: { PROJEKTOR_E2E_STORAGE_DIRECTORY: storageDirectory },
    cwd: repositoryRoot,
    /*
     * The API fixture initializes Core over native RPC. Only Core applies its
     * ledger-backed temporary schema. Neither external adapter receives DB.
     */
    url: 'http://127.0.0.1:4392/auth/me',
    timeout: 180_000,
    reuseExistingServer: false,
    stdout: 'pipe',
    stderr: 'pipe',
  },
})
