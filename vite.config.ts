import tailwindcss from '@tailwindcss/vite'
import { generateIgnorePatterns } from '@totto2727/gitignore-patterns'
import lintPreset from '@totto2727/oxlint/preset/application'
import reylo from '@totto2727/reylo/vite'
import { plugin } from 'effect/ui/html/HtmlServerVite'
import { defineConfig } from 'vite-plus'

import { nativeWorkerProject } from './tests/native-workers/project.ts'
import { deployment } from './worker-graph.ts'

const ignorePatterns = await generateIgnorePatterns(new URL('.', import.meta.url))

export default defineConfig({
  fmt: {
    arrowParens: 'always',
    experimentalSortImports: { ignoreCase: true, newlinesBetween: true, order: 'asc' },
    experimentalSortPackageJson: true,
    ignorePatterns,
    jsxSingleQuote: true,
    printWidth: 120,
    proseWrap: 'preserve',
    semi: false,
    singleQuote: true,
  },
  lint: {
    extends: [lintPreset],
    ignorePatterns,
    options: { typeAware: true, typeCheck: true },
    overrides: [
      // Test doubles intentionally implement only the host behavior exercised by each test.
      {
        files: [
          '**/*.test.ts',
          'src/api/test/fixture-api.ts',
          'src/api/test/native-fetch.ts',
          'src/web/server/test/resources.ts',
          'src/web/test/database.ts',
          'tests/native-workers/native-fixture-core.ts',
        ],
        rules: { 'typescript/no-unsafe-type-assertion': 'off' },
      },
      // Cloudflare and Alchemy dispatch these exact Worker entrypoints through their default exports.
      {
        files: [
          'src/api/worker.ts',
          'src/web/worker.ts',
          'workers/core.ts',
          'tests/e2e-alchemy/api.worker.ts',
          'tests/e2e-alchemy/core.worker.ts',
          'tests/native-workers/api.worker.ts',
          'tests/native-workers/core.worker.ts',
        ],
        rules: { 'import/no-default-export': 'off' },
      },
      // Effect UI reads the server route layer from this document entrypoint.
      { files: ['src/web/effect-ui/entry.server.ts'], rules: { 'import/no-default-export': 'off' } },
      // Migration fixtures use native SQLite, including historical FTS databases and synchronous setup.
      {
        files: [
          'src/db/test/migration-upgrades.test.ts',
          'src/db/test/migrations.test.ts',
          'src/db/test/review-target-migration.test.ts',
          'src/web/test/database.ts',
          'standard-migrations-adoption.test.ts',
        ],
        rules: { 'rules/no-node-imports': ['error', { allow: ['sqlite'] }] },
      },
      {
        files: ['src/db/test/helpers.ts'],
        rules: { 'rules/no-node-imports': ['error', { allow: ['fs', 'sqlite'] }] },
      },
      // The test hosts require a multipart Buffer, an RPC context, and the native module list.
      {
        files: ['tests/e2e-alchemy/reader-fixtures.ts'],
        rules: { 'rules/no-node-imports': ['error', { allow: ['buffer'] }] },
      },
      {
        files: ['tests/native-workers/native-fixture-core.ts'],
        rules: { 'rules/no-node-imports': ['error', { allow: ['async_hooks'] }] },
      },
      {
        files: ['tests/native-workers/project.ts'],
        rules: { 'rules/no-node-imports': ['error', { allow: ['module'] }] },
      },
      // Standalone build-time CLI entrypoint that replays migrations and emits Reylo SQL declarations.
      {
        files: ['scripts/prepare-analysis-db.ts'],
        rules: { 'rules/no-effect-provide': 'off', 'rules/no-effect-runtime-run': 'off' },
      },
    ],
  },
  plugins: [
    reylo(),
    tailwindcss(),
    // Let Alchemy's Workerd middleware own routes in dev. Effect still builds the shared HTML document.
    { ...plugin({ entry: deployment.frontend.documentEntry }), enforce: 'post' },
  ],
  environments: { client: { build: { outDir: deployment.frontend.clientDirectory } } },
  resolve: { tsconfigPaths: true },
  run: {
    tasks: {
      check: { command: 'vp check', dependsOn: ['typecheck'] },
      ci: { command: '', dependsOn: ['check', 'test'] },
      'db:prepare': { cache: false, command: 'node scripts/prepare-analysis-db.ts' },
      deploy: {
        cache: false,
        command: 'alchemy deploy --config alchemy.run.ts --stage production',
        dependsOn: ['db:prepare'],
      },
      dev: {
        cache: false,
        command: 'node --import @totto2727/reylo/register node_modules/alchemy/bin/cli.js dev --config alchemy.run.ts',
        dependsOn: ['db:prepare'],
      },
      e2e: {
        cache: false,
        command: 'playwright test --config tests/e2e-alchemy/playwright.config.ts',
        dependsOn: ['db:prepare'],
      },
      fix: { command: 'vp check --fix', dependsOn: ['db:prepare'] },
      plan: {
        cache: false,
        command: 'alchemy plan --config alchemy.run.ts --stage production',
        dependsOn: ['db:prepare'],
      },
      test: { command: 'vp test run', dependsOn: ['db:prepare'] },
      'test:workers': { command: 'vp test run --project workers', dependsOn: ['db:prepare'] },
      typecheck: {
        cache: { input: [{ auto: true }, 'db/**', 'migrations/**'] },
        command: 'vp exec tsc -p tsconfig.reylo.json --noEmit --runExternalCode',
        dependsOn: ['db:prepare'],
      },
    },
  },
  test: {
    projects: [
      { extends: false, ...nativeWorkerProject },
      {
        extends: false,
        plugins: [reylo()],
        resolve: { tsconfigPaths: true },
        test: {
          dir: 'src/web',
          environment: 'node',
          name: 'web',
          restoreMocks: true,
          server: { deps: { inline: ['@cloudflare/workers-oauth-provider'] } },
        },
      },
      {
        extends: false,
        plugins: [reylo()],
        resolve: { tsconfigPaths: true },
        test: {
          environment: 'node',
          include: ['*.test.ts', 'src/api/test-node/**/*.test.ts', 'src/{core,db,services}/**/*.test.ts'],
          name: 'node',
        },
      },
    ],
  },
})
