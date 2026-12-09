import { Effect, Predicate } from 'effect'

import { d1Commands } from '#db/reylo.ts'

import { effectiveProjectRole, isWorkspaceAdmin } from './access.ts'
import { NotFoundError } from './errors.ts'
import findProjectInWorkspaceQuery from './sql/find-project-in-workspace.sql'
import type { ServiceCtx } from './types.ts'

export const runProjectMetricQuery = function runProjectMetricQuery<Input extends { projectId: string }, Output, Error>(
  ctx: ServiceCtx,
  input: Input,
  query: (db: D1Database, workspaceId: string, input: Input) => Effect.Effect<Output, Error>,
): Effect.Effect<Output, unknown> {
  return Effect.gen(function* () {
    const project = yield* d1Commands(ctx.db).run(findProjectInWorkspaceQuery, {
      projectId: input.projectId,
      workspaceId: ctx.workspaceId,
    })
    // PROJ-311: a non-admin without a grant can't see the project's metrics.
    if (
      !project ||
      (!isWorkspaceAdmin(ctx.role) &&
        Predicate.isNullish(yield* Effect.promise(async () => effectiveProjectRole(ctx, input.projectId))))
    ) {
      return yield* Effect.fail(new NotFoundError('Project not found'))
    }
    return yield* query(ctx.db, ctx.workspaceId, input)
  })
}
