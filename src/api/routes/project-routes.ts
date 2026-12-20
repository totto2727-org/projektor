import { codeHeatmapRoutes } from './code-heatmap.ts'
import { feedbackSourceLookupRoutes, feedbackSourcesRoutes } from './feedback-sources.ts'
import { flowMetricsRoutes } from './flow-metrics.ts'
import { groupsRoutes } from './groups.ts'
import { projectActivityRoutes } from './project-activity.ts'
import { feedbackRoutes } from './project-feedback.ts'
import { projectsRoutes } from './projects.ts'
import { workspacesRoutes } from './workspaces.ts'

export const projectRoutes = [
  ...workspacesRoutes,
  ...groupsRoutes,
  ...projectsRoutes,
  ...flowMetricsRoutes,
  ...codeHeatmapRoutes,
  ...projectActivityRoutes,
  ...feedbackSourcesRoutes,
  ...feedbackSourceLookupRoutes,
  ...feedbackRoutes,
]
