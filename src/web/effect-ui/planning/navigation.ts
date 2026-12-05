import { Schema } from 'effect'
import { Html } from 'effect/ui/html'

import { PlanningScopeSchema } from './contract.ts'
import { planningNav, routeNames } from './frame.ts'

const PlanningPages = Schema.Literals(routeNames.map(({ path }) => path))

export const PlanningNavigation = Html.component({
  name: 'ProjektorPlanningNavigation',
  props: Schema.Struct({
    target: PlanningScopeSchema,
    page: PlanningPages,
    projectHref: Schema.String,
    projectName: Schema.String,
  }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { target, page, projectHref, projectName } = html.props
    return html.nav
      .attr('aria-label', 'Project planning')
      .class('flex flex-wrap items-center gap-4 border-b border-border pb-3')
      .children(
        html.a.attr('href', '/').children('Projects'),
        html.a.attr('href', projectHref).children(projectName),
        planningNav(target).map(({ path, title, href }) =>
          html.a
            .key(path)
            .attr('href', href)
            .attr('aria-current', page === path ? 'page' : undefined)
            .children(title),
        ),
      )
  },
})

export const ProjectFrame = Schema.Struct({
  target: PlanningScopeSchema,
  projectHref: Schema.String,
  projectName: Schema.String,
})
