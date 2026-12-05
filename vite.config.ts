import tailwindcss from '@tailwindcss/vite'
import { generateIgnorePatterns } from '@totto2727/gitignore-patterns'
import lintPreset from '@totto2727/oxlint/preset/application'
// oxlint-disable-next-line rules/no-effect-subpath-import -- The official Vite plugin is not exported from effect/ui.
import { plugin } from 'effect/ui/html/HtmlServerVite'
import { defineConfig } from 'vite-plus'

import { nativeWorkerProject } from './tests/native-workers/project.ts'
import { deployment } from './worker-graph.ts'

const ignorePatterns = await generateIgnorePatterns(new URL('.', import.meta.url))

// oxlint-disable-next-line import/no-default-export -- Vite loads its configuration from the default export.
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
    overrides: [{ files: ['src/web/effect-ui/**/*'], rules: { 'rules/no-effect-subpath-import': 'off' } }],
  },
  plugins: [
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
      deploy: { cache: false, command: 'alchemy deploy --config alchemy.run.ts --stage production' },
      dev: { cache: false, command: 'alchemy dev --config alchemy.run.ts' },
      e2e: { cache: false, command: 'playwright test --config tests/e2e-alchemy/playwright.config.ts' },
      fix: 'vp check --fix',
      plan: { cache: false, command: 'alchemy plan --config alchemy.run.ts --stage production' },
      test: 'vp test run',
      'test:workers': 'vp test run --project workers',
      typecheck: 'vp exec tsc --noEmit',
    },
  },
  test: {
    projects: [
      { extends: false, ...nativeWorkerProject },
      {
        extends: false,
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
