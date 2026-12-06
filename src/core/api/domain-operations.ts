import type { Effect } from 'effect'

import type { CoreEnvironment } from '#core/environment.ts'

import { bindDomainHandlers } from './domain-bindings.ts'
import type { BoundDomainHandlers } from './domain-bindings.ts'
import { collaborationOperations } from './domain-collaboration.ts'
import { planningOperations } from './domain-planning.ts'
import { wikiOperations, workspaceOperations } from './domain-workspace.ts'

const operations = { ...collaborationOperations, ...planningOperations, ...wikiOperations, ...workspaceOperations }

export const makeApiDomainHandlers = <R>(
  envSource: Effect.Effect<CoreEnvironment, never, R>,
): BoundDomainHandlers<R, typeof operations> => bindDomainHandlers(operations, envSource)
