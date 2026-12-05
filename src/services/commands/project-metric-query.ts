import { and, eq } from 'drizzle-orm'
import { Effect, Predicate } from 'effect'

import { drizzle, schema } from '#db'

import { effectiveProjectRole, isWorkspaceAdmin } from './access.ts'
import { NotFoundError } from './errors.ts'
import type { ServiceCtx } from './types.ts'

export const runProjectMetricQuery = async function runProjectMetricQuery<
  Input extends { projectId: string },
  Output,
  Error,
>(
  ctx: ServiceCtx,
  input: Input,
  query: (db: D1Database, workspaceId: string, input: Input) => Effect.Effect<Output, Error>,
): Promise<Output> {
  const orm = drizzle(ctx.db, { schema })
  const project = await orm
    .select({ id: schema.projects.id })
    .from(schema.projects)
    .where(and(eq(schema.projects.id, input.projectId), eq(schema.projects.workspaceId, ctx.workspaceId)))
    .get()
  if (!project) {
    throw new NotFoundError('Project not found')
  }
  // PROJ-311: a non-admin without a grant can't see the project's metrics.
  if (!isWorkspaceAdmin(ctx.role) && Predicate.isNullish(await effectiveProjectRole(ctx, input.projectId))) {
    throw new NotFoundError('Project not found')
  }
  // oxlint-disable-next-line rules/no-effect-runtime-run -- The Promise metric commands delegate the project membership check and metric query to this operation.
  return Effect.runPromise(query(ctx.db, ctx.workspaceId, input))
}
