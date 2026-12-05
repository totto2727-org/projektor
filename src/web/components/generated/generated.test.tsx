// oxlint-disable-next-line rules/no-node-imports -- At test execution, read and parse the generator JSON before reading the integration stylesheet.
import { readFile } from 'node:fs/promises'

import { Iterable } from 'effect'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test } from 'vite-plus/test'

import { cn } from '@/lib/utils.ts'

import { Badge } from './badge.tsx'
import { Button } from './button.tsx'
import { Card, CardContent, CardHeader, CardTitle } from './card.tsx'
import { Field, FieldError, FieldLabel } from './field.tsx'
import { Input } from './input.tsx'

const titleRequiredErrors = [{ message: 'Title is required' }]

// Application integration checks, not modifications to official generated primitives.
describe('official Base UI component integration', () => {
  test('retains Base UI button semantics and merges caller classes', () => {
    const html = renderToStaticMarkup(
      // oxlint-disable-next-line react/forbid-component-props -- This assertion covers caller class forwarding through Base UI Button.
      <Button disabled className='h-12'>
        Save
      </Button>,
    )
    expect(html).toContain('data-slot="button"')
    expect(html).toContain('disabled=""')
    expect(html).toContain('Save')
    expect(html).toContain('h-12')
    expect(cn('h-8', 'h-12')).toBe('h-12')
  })

  test('keeps form labels, input naming and field errors available to adapters', () => {
    const html = renderToStaticMarkup(
      <Field>
        <FieldLabel htmlFor='generated-title'>Title</FieldLabel>
        <Input id='generated-title' name='title' required aria-invalid />
        <FieldError errors={titleRequiredErrors} />
      </Field>,
    )
    expect(html).toContain('for="generated-title"')
    expect(html).toContain('name="title"')
    expect(html).toContain('aria-invalid="true"')
    expect(html).toContain('role="alert"')
    expect(html).toContain('Title is required')
  })

  test('renders generated card and badge slots without legacy UI implementations', () => {
    expect.hasAssertions()
    const html = renderToStaticMarkup(
      <Card>
        <CardHeader>
          <CardTitle>Project</CardTitle>
        </CardHeader>
        <CardContent>
          <Badge>Active</Badge>
        </CardContent>
      </Card>,
    )
    Iterable.forEach(['card', 'card-header', 'card-title', 'card-content', 'badge'], (slot) => {
      expect(html).toContain(`data-slot="${slot}"`)
    })
  })

  test('keeps official Base UI generation aliases and Tailwind v4 theme integration', async () => {
    const config: unknown = JSON.parse(await readFile(new URL('../../../../components.json', import.meta.url), 'utf8'))
    const css = await readFile(new URL('../../styles/shadcn.css', import.meta.url), 'utf8')
    expect(config).toMatchObject({
      style: 'base-nova',
      rsc: true,
      aliases: { ui: '@/components/generated', utils: '@/lib/utils' },
      tailwind: { config: '' },
    })
    expect(css).toMatch(/@import\s+["']shadcn\/tailwind\.css["']/u)
    expect(css).toMatch(/\[data-theme=["']dark["']\]/u)
    expect(css).toContain('--sidebar: var(--nav-bg')
    expect(css).not.toContain('@fontsource-variable/geist')
  })
})
