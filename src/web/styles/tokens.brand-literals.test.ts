// oxlint-disable-next-line rules/no-node-imports -- Read the original token stylesheet once during test collection so all cases inspect the same source text.
import { readFile } from 'node:fs/promises'

import { describe, expect, test } from 'vite-plus/test'

const tokensCss = await readFile(new URL('tokens.css', import.meta.url), 'utf8')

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

describe('tokens.css — brand-derived tokens stay derived from --accent (PROJ-754)', () => {
  test('never reintroduces the hardcoded indigo/blue literals that accent-derived tokens replaced', () => {
    expect(tokensCss).not.toContain('rgba(37, 99, 235')
    expect(tokensCss).not.toContain('rgba(129, 140, 248')
    expect(tokensCss).not.toContain('rgba(79, 70, 229')
  })

  test.each(BRAND_DERIVED_PROPERTIES)(
    "--light-%s and --dark-%s reference their theme's --accent, not a literal color",
    (name) => {
      const lightMatch = /--light-(?<property>[a-z0-9-]+):\s*(?<value>[^;]+);/gu
      const darkMatch = /--dark-(?<property>[a-z0-9-]+):\s*(?<value>[^;]+);/gu

      const findValue = (regex: RegExp, propName: string): undefined | string => {
        for (const match of tokensCss.matchAll(regex)) {
          const { groups } = match
          if (groups?.property === propName) {
            return groups.value
          }
        }
        return undefined
      }

      const lightValue = findValue(lightMatch, name)
      const darkValue = findValue(darkMatch, name)

      expect(lightValue, `--light-${name} should be declared`).toBeDefined()
      expect(darkValue, `--dark-${name} should be declared`).toBeDefined()
      expect(lightValue).toContain('var(--light-accent)')
      expect(darkValue).toContain('var(--dark-accent)')
    },
  )
})
