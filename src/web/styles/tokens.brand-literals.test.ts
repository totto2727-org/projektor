import { NodeFileSystem, NodePath } from '@effect/platform-node'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

const readTokens = Effect.gen(function* () {
  const paths = yield* Path.Path
  const files = yield* FileSystem.FileSystem
  return yield* files.readFileString(paths.join(import.meta.dirname, 'tokens.css'))
})

const tokenFileServices = Layer.merge(NodeFileSystem.layer, NodePath.layer)

// oxlint-disable-next-line rules/no-effect-runtime-run -- Read the original CSS once at the test module boundary, before Vite transforms it.
const tokensCss = await Effect.runPromise(readTokens.pipe(Effect.provide(tokenFileServices)))

const BRAND_DERIVED_PROPERTIES = [
  'priority-medium-text',
  'priority-medium-bg',
  'priority-medium-solid',
  'status-in-progress',
  'sprint-active-bg',
  'sprint-active-border',
  'dropzone-bg',
  'sprint-notice-bg',
  'sprint-notice-border',
  'velocity-bar-bg',
  'chart-seq-1',
  'chart-seq-2',
  'chart-seq-3',
  'chart-seq-4',
]

const findValue = (regex: RegExp, propName: string): undefined | string =>
  tokensCss.matchAll(regex).find(({ groups }) => groups?.property === propName)?.groups?.value

describe('tokens.css — brand-derived tokens stay derived from --accent (PROJ-754)', () => {
  test('never reintroduces the hardcoded indigo/blue literals that accent-derived tokens replaced', () => {
    expect(tokensCss).not.toContain('rgba(37, 99, 235')
    expect(tokensCss).not.toContain('rgba(129, 140, 248')
    expect(tokensCss).not.toContain('rgba(79, 70, 229')
  })

  test.each(BRAND_DERIVED_PROPERTIES)('property %s derives its light and dark values from the theme accent', (name) => {
    const lightMatch = /--light-(?<property>[a-z0-9-]+):\s*(?<value>[^;]+);/gu
    const darkMatch = /--dark-(?<property>[a-z0-9-]+):\s*(?<value>[^;]+);/gu

    const lightValue = findValue(lightMatch, name)
    const darkValue = findValue(darkMatch, name)

    expect(lightValue, `--light-${name} should be declared`).toBeDefined()
    expect(darkValue, `--dark-${name} should be declared`).toBeDefined()
    expect(lightValue).toContain('var(--light-accent)')
    expect(darkValue).toContain('var(--dark-accent)')
  })
})
