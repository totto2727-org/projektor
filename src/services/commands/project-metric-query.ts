import { and, eq } from 'drizzle-orm'
import { Effect, Function, Predicate } from 'effect'

import { drizzle, schema } from '#db'

import { effectiveProjectRole, isWorkspaceAdmin } from './access.ts'
import { NotFoundError } from './errors.ts'
import type { ServiceCtx } from './types.ts'

export const runProjectMetricQuery = function runProjectMetricQuery<Input extends { projectId: string }, Output, Error>(
  ctx: ServiceCtx,
  input: Input,
  query: (db: D1Database, workspaceId: string, input: Input) => Effect.Effect<Output, Error>,
): Effect.Effect<Output, unknown> {
  return Effect.gen(function* () {
    const orm = drizzle(ctx.db, { schema })
    const project = yield* Effect.tryPromise({
      try: async () =>
        orm
          .select({ id: schema.projects.id })
          .from(schema.projects)
          .where(and(eq(schema.projects.id, input.projectId), eq(schema.projects.workspaceId, ctx.workspaceId)))
          .get(),
      catch: Function.identity,
    })
    // PROJ-311: a non-admin without a grant can't see the project's metrics.
    if (
      !project ||
      (!isWorkspaceAdmin(ctx.role) &&
        Predicate.isNullish(
          yield* Effect.tryPromise({
            try: async () => effectiveProjectRole(ctx, input.projectId),
            catch: Function.identity,
          }),
        ))
    ) {
      return yield* Effect.fail(new NotFoundError('Project not found'))
    }
    return yield* query(ctx.db, ctx.workspaceId, input)
  })
}
