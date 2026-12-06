import { Effect, Function, Iterable, Predicate, Schema, SchemaIssue } from 'effect'

import { ComposePlaybookSchema } from '#contracts/inputs/playbooks.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { drizzle, schema } from '#db'

import { NotFoundError, ValidationError } from './errors.ts'
import { fetchAgentWipCap } from './issue-leases.ts'
import { getIssue } from './issues.ts'
import { EPIC_GOAL_TEMPLATE, PLAYBOOKS } from './playbook-content.ts'
import type { ServiceCtx } from './types.ts'

const NO_OPEN_CHILDREN = 0
const DEFAULT_VARIANT = 'bounded'
const DEFAULT_REVIEW_MODEL = 'opus'
const DEFAULT_CADENCE = 2
const DEFAULT_CHECKPOINT_INTERVAL = 10

const formatComposeIssues = SchemaIssue.makeFormatterStandardSchemaV1()
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- Core must validate untrusted compose arguments before executing the command.
const decodeComposeInput = Schema.decodeUnknownEffect(ComposePlaybookSchema, { errors: 'all' })

const invalidComposeInput = (error: Schema.SchemaError): ValidationError => {
  const formErrors: string[] = []
  const fieldErrors = new Map<string, string[]>()
  Iterable.forEach(formatComposeIssues(error.issue).issues, ({ message, path }) => {
    const segment = path?.[0]
    const field = Predicate.isObject(segment) ? segment.key : segment
    if (Predicate.isString(field)) {
      fieldErrors.set(field, [...(fieldErrors.get(field) ?? []), message])
    } else {
      formErrors.push(message)
    }
  })
  return new ValidationError({ formErrors, fieldErrors: Object.fromEntries(fieldErrors) })
}

/*
 * Plain split/join instead of String.replace: replace's *replacement* string
 * treats "$&", "$`", "$'", "$$" as special patterns, so a caller-controlled
 * epic title or review model containing e.g. "$'" would silently corrupt the
 * directive.
 */
const fillPlaceholder = function fillPlaceholder(template: string, placeholder: string, value: string): string {
  return template.split(placeholder).join(value)
}

const fillEpicGoalDirective = function fillEpicGoalDirective(params: {
  variant: 'bounded' | 'full'
  reviewModel: string
  cadence: number
  checkpointInterval: number
  epicTitle: string
  epicRef: string
  openChildCount: number
  wipLimit: number
}): string {
  const epicLabel = `${params.epicRef} ("${params.epicTitle}")`
  const clauses = [
    fillPlaceholder(EPIC_GOAL_TEMPLATE.goal, '{EPIC}', epicLabel),
    EPIC_GOAL_TEMPLATE.auditFirst,
    EPIC_GOAL_TEMPLATE.loop,
    EPIC_GOAL_TEMPLATE.selfFeed[params.variant],
    fillPlaceholder(
      fillPlaceholder(EPIC_GOAL_TEMPLATE.reviewCadence, '{N}', String(params.cadence)),
      '{MODEL}',
      params.reviewModel,
    ),
    fillPlaceholder(EPIC_GOAL_TEMPLATE.humanCheckpoint, '{CHECKPOINT_INTERVAL}', String(params.checkpointInterval)),
    EPIC_GOAL_TEMPLATE.doneWhen[params.variant],
    EPIC_GOAL_TEMPLATE.decisionsLog,
  ]

  const liveData =
    params.openChildCount > NO_OPEN_CHILDREN
      ? `**Live data:** ${params.openChildCount} open child ticket(s) on the epic; ` +
        `project agent WIP limit is ${params.wipLimit}.`
      : `**Live data:** the epic has no open child tickets yet — file some before looping; ` +
        `project agent WIP limit is ${params.wipLimit}.`

  return [...clauses, liveData].map((clause) => `> ${clause}`).join('\n>\n')
}

export const composePlaybook = Effect.fn('composePlaybook')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<{ name: string; variant: 'full' | 'bounded'; directive: string }, unknown> {
  const { name, params } = yield* decodeComposeInput(raw).pipe(Effect.mapError(invalidComposeInput))

  /* Epic-goal is the only composable playbook today; a future second playbook
   * needs its own composer branch here rather than a generic dispatch table —
   * not worth building ahead of a second real case. */
  const playbook = PLAYBOOKS.find((selectedPlaybook) => selectedPlaybook.name === name && name === 'epic-goal')
  if (!playbook) {
    return yield* Effect.fail(
      new NotFoundError(`Unknown or non-composable playbook "${name}"`, {
        validNames: PLAYBOOKS.filter((selectedPlaybook) => selectedPlaybook.name === 'epic-goal').map(
          (selectedPlaybook) => selectedPlaybook.name,
        ),
      }),
    )
  }

  const variant = params.variant ?? DEFAULT_VARIANT
  const reviewModel = params.reviewModel ?? DEFAULT_REVIEW_MODEL
  const cadence = params.cadence ?? DEFAULT_CADENCE
  const checkpointInterval = params.checkpointInterval ?? DEFAULT_CHECKPOINT_INTERVAL

  const issue = yield* getIssue(ctx, { ref: params.epicRef })

  const orm = drizzle(ctx.db, { schema })
  const wipLimit = yield* Effect.tryPromise({
    try: async () => fetchAgentWipCap(orm, ctx, issue.project_id),
    catch: Function.identity,
  })

  const directive = fillEpicGoalDirective({
    variant,
    reviewModel,
    cadence,
    checkpointInterval,
    epicTitle: issue.title,
    epicRef: `${String(issue.project_key)}-${issue.number}`,
    openChildCount: issue.rollup.remaining,
    wipLimit,
  })

  return fieldsInOrder([
    ['name', playbook.name],
    ['variant', variant],
    ['directive', directive],
  ])
})
