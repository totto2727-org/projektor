import { Schema } from 'effect'
import { Head } from 'effect/ui'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Effect publishes HTML rendering separately from the host-neutral UI primitives.
import { Html, HtmlHead } from 'effect/ui/html'
// oxlint-disable-next-line rules/no-effect-subpath-import -- The official Effect UI Kit has its own public entry point.
import { Button } from 'effect/ui/kit'

import { DeploymentBrand } from '#contracts/deployment-brand.ts'

const concepts = [
  ['Project', 'A named body of work (e.g. “Website Redesign”). Every issue lives inside a project.'],
  [
    'Issue',
    'A single piece of work, such as a bug to fix, a feature to build, or a task to do. The basic unit everything else is organised around.',
  ],
  [
    'Status',
    'Where an issue is in its life: Backlog (not started) → Todo (ready to start) → In Progress (being worked on) → In Review (done, being checked) → Done.',
  ],
  ['Sprint', 'A fixed time window (often 1–2 weeks) used to plan and track a batch of issues together.'],
  ['Epic', 'A large body of work broken down into several smaller, related issues.'],
  ['Priority', 'How urgent an issue is: Urgent, High, Medium, Low, or None.'],
  ['Groups', 'Teams of members that share the same project access permissions.'],
  ['Tokens', 'API keys that let external tools or AI agents act on your behalf.'],
  [
    'Comments',
    'Discussion and updates attached to an issue, including the completion report an agent or teammate leaves when their work is ready to check.',
  ],
] as const

const workflow = [
  'Someone creates an issue describing work to do.',
  "Issues are triaged and moved out of the Backlog once they're ready to start.",
  'Someone, or an AI agent, picks it up and works on it (In Progress).',
  "When the work's done, it moves to In Review for a check.",
  "Once accepted, it's marked Done.",
] as const

const MAIN_ID = 'main-content'

const PublicPageProps = Schema.Struct({ brand: DeploymentBrand, returnTo: Schema.String })

const PublicHeader = Html.component({
  name: 'ProjektorPublicHeader',
  props: PublicPageProps,
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: (page) => page.model,
  view: (html) => {
    const { brand, returnTo } = html.props
    const mark = html.span.class('brand-mark').attr('aria-hidden', 'true').children(brand.mark)
    const home = html.a.class('topbar-brand').attr('href', '/').children(mark, brand.name)
    const action = html.input.attr('type', 'hidden').attr('name', 'action').attr('value', 'login')
    const destination = html.input.attr('type', 'hidden').attr('name', 'redirect_url').attr('value', returnTo)
    const submit = Button(html, { props: { type: 'submit' } })
      .class('rounded-md px-3 py-2 text-sm font-medium hover:bg-surface')
      .children('Log in')
    const login = html.form.attr('method', 'post').attr('action', '/auth/session').children(action, destination, submit)
    return html.header
      .class('flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3')
      .children(home, login)
  },
})

export const HelpPage = Html.component({
  name: 'ProjektorHelp',
  props: PublicPageProps,
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: (page) => page.model,
  head: ({ props: { brand } }) => [
    Head.title(`Help · ${brand.name}`),
    HtmlHead.lang('en'),
    HtmlHead.meta({ name: 'description', content: `A glossary and typical workflow for ${brand.name}.` }),
    HtmlHead.link({ rel: 'icon', href: brand.logoUrl ?? '/favicon.svg' }),
    HtmlHead.link({ rel: 'apple-touch-icon', href: brand.logoUrl ?? '/icon-192.png' }),
  ],
  view: (html) => {
    const { brand, returnTo } = html.props
    const skip = html.a.class('skip-link').attr('href', `#${MAIN_ID}`).children('Skip to content')
    const topbar = PublicHeader(html, { props: { brand, returnTo } })

    const title = html.h1.class('mb-2 text-2xl font-bold text-text').children('Getting started')
    const introduction = html.p
      .class('text-text-muted')
      .children(
        `A quick reference for the terms used around ${brand.name}, useful if you're new to this kind of team-planning tool.`,
      )
    const heading = html.header.class('mb-6').children(title, introduction)

    const definitions = concepts.map(([term, definition]) => {
      const name = html.dt.class('font-semibold').children(term)
      const description = html.dd.class('mt-1 text-sm leading-relaxed').children(definition)
      return html.div.key(term).children(name, description)
    })
    const glossaryTitle = html.h2.class('mb-3 text-lg font-semibold').children('Key concepts')
    const glossary = html.dl.class('grid gap-4').children(definitions)
    const glossarySection = html.section.class('mb-8').children(glossaryTitle, glossary)

    const steps = workflow.map((step) => html.li.key(step).children(step))
    const workflowTitle = html.h2.class('mb-3 text-lg font-semibold').children('Typical workflow')
    const workflowList = html.ol.class('list-decimal pl-5 text-sm leading-relaxed').children(steps)
    const workflowSection = html.section.children(workflowTitle, workflowList)
    const main = html.main
      .attr('id', MAIN_ID)
      .attr('tabindex', '-1')
      .class('page-container max-w-2xl')
      .children(heading, glossarySection, workflowSection)

    return html.div.children(skip, topbar, main)
  },
})
