import { describe, expect, it } from '@effect/vitest'
import { Effect, Iterable } from 'effect'

import { renderMarkdownDocument, sanitizeMarkdownHtml } from './render.ts'

describe('untrusted runtime Comark', () => {
  it.effect('renders mdts standard footnotes, math, Mermaid SVG and Shiki on the server', () =>
    Effect.gen(function* () {
      const { html } = yield* renderMarkdownDocument(
        '## Standard\n\nText[^note] and $x^2$.\n\n[^note]: A footnote\n\n```ts\nconst answer = 42\n```\n\n```mermaid\ngraph TD\n A --> B\n```',
      )

      expect(
        [
          'id="standard"',
          'footnote',
          'katex',
          'shiki',
          'github-light',
          '--shiki-dark:',
          '<svg',
          'viewBox',
          '--bg:#FFFFFF',
        ].filter((fragment) => !html.includes(fragment)),
      ).toStrictEqual([])
      expect(html).not.toContain('<style')
      expect(html).not.toContain('fonts.googleapis.com')
    }),
  )

  it.effect('takes heading ids and ToC from the same compiled document', () =>
    Effect.gen(function* () {
      expect.hasAssertions()

      const rendered = yield* renderMarkdownDocument('## **Overview**\n\n## Overview\n\n### 日本語\n\n## Last')

      expect(rendered.toc.map(({ text }) => text)).toStrictEqual(['Overview', 'Overview', '日本語', 'Last'])

      Iterable.forEach(rendered.toc, (heading) => {
        expect(rendered.html).toContain(`id="${heading.id}"`)
      })

      expect(new Set(rendered.toc.map(({ id }) => id)).size).toBe(4)
    }),
  )

  it.effect('resolves Wiki text nodes without interpreting labels as Markdown or touching code', () =>
    Effect.gen(function* () {
      const { html } = yield* renderMarkdownDocument(
        '[[Café|safe *label*]] [[Missing]]\n\n`[[Café]]`\n\n```text\n[[Café]]\n```',
        {
          pages: [{ title: 'Cafe\u0301', slug: 'café' }],
          workspaceSlug: 'team',
          projectId: 'project',
        },
      )

      expect(html).toContain('/wiki/caf%C3%A9?workspace=team&amp;projectId=project')
      expect(
        ['safe *label*', 'wiki-link-broken', 'createTitle=Missing&amp;workspace=team&amp;projectId=project'].filter(
          (fragment) => !html.includes(fragment),
        ),
      ).toStrictEqual([])
      expect(html).toContain('<code>[[Café]]</code>')
      expect(html.match(/href="\/wiki\/caf/gu)).toHaveLength(1)
    }),
  )

  it.effect('strips script, SVG event handlers, foreignObject, unsafe schemes and CSS', () =>
    Effect.gen(function* () {
      const { html } = yield* renderMarkdownDocument(
        '<script>evil()</script><img src="/image" onerror="evil()"><a href="javascript:evil()">bad</a>\n\n<svg onload="evil()"><foreignObject><iframe src="https://evil.invalid"></iframe></foreignObject><path fill="url(https://evil.invalid)" /></svg>\n\n<span style="color:#123456;background-image:url(https://evil.invalid)">safe</span>',
      )

      expect(html).not.toMatch(/<script|onerror|onload|javascript:|foreignObject|iframe|background-image|url\(https/u)
      expect(html).not.toContain('evil()')
    }),
  )

  it.effect('sanitizes malformed Mermaid plugin fallback as well as authored HTML', () =>
    Effect.gen(function* () {
      const { html } = yield* renderMarkdownDocument('```mermaid\n<script>alert(1)</script>\n```')

      expect(html).not.toContain('<script')
      expect(sanitizeMarkdownHtml('<svg><path fill="URL(https://evil.invalid)" /></svg>')).not.toContain('evil.invalid')
    }),
  )
})
