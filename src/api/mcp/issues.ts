import { Effect, Predicate, Schema } from 'effect'

import {
  createIssue,
  deleteIssue,
  getIssue,
  getIssuesBatch,
  getPrioritizedIssues,
  listIssues,
  searchIssues,
  updateIssue,
} from '#api/services/issues.ts'
import { ValidationError, validationIssues } from '#contracts/errors.ts'
import { BooleanQuerySchema, EntityIdSchema, NumberQuerySchema, decodeEffectWith } from '#contracts/inputs/common.ts'
import {
  CreateIssueSchema,
  GetIssueFields,
  GetIssuesBatchFields,
  ListIssuesSchema,
  SearchIssuesInputSchema,
  UpdateIssueFields,
} from '#contracts/inputs/issues.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'

import { CREATE, DESTRUCTIVE, IDEMPOTENT_WRITE, READ } from './annotations.ts'
import { OMISSION_NOTE, ShapeOptsFields, capPage, shapeIssue, splitShapeOpts, toPage } from './serialize.ts'
import type { MCPTool } from './types.ts'
import { ISSUE_BODY_MAX_CHARS, LIST_BODY_MAX_CHARS, bodyPreview, windowText } from './windowing.ts'

const NO_BODY_PREVIEW_CHARS = 0

const BodyCharsSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(NO_BODY_PREVIEW_CHARS),
  Schema.isLessThanOrEqualTo(LIST_BODY_MAX_CHARS),
).annotate({
  description:
    `Include the first N characters of each item's body (0-${LIST_BODY_MAX_CHARS}, default 0 = ` +
    'no body); a cut body carries `bodyTruncated:true`. Read the rest with get_issue. ' +
    '`includeBody:true` still returns whole bodies.',
})

const ListIssuesMcpSchema = Schema.Struct({
  ...ListIssuesSchema.fields,
  bodyChars: Schema.optionalKey(BodyCharsSchema),
  ...ShapeOptsFields,
})

const GetIssueMcpSchema = Schema.Struct({
  ...GetIssueFields.fields,
  cursor: Schema.optionalKey(
    Schema.String.annotate({ description: "Continue a long body: pass the previous result's `next` unchanged" }),
  ),
  ...ShapeOptsFields,
})

const GetIssuesBatchMcpSchema = Schema.Struct({
  ...GetIssuesBatchFields.fields,
  bodyChars: Schema.optionalKey(BodyCharsSchema),
  ...ShapeOptsFields,
})

const IssueIdInput = Schema.Struct({
  id: EntityIdSchema.annotate({ description: 'UUID of the issue, or a ref like PROJ-42' }),
})

const UpdateIssueMcpSchema = Schema.Struct({
  id: EntityIdSchema.annotate({ description: 'UUID of the issue, or a ref like PROJ-42' }),
  ...UpdateIssueFields.fields,
})

const GetPrioritizedIssuesMcpSchema = Schema.Struct({
  limit: Schema.optionalKey(NumberQuerySchema.annotate({ description: 'Max issues to return (default 10, max 100)' })),
  includeBacklog: Schema.optionalKey(
    BooleanQuerySchema.annotate({ description: 'Include backlog-status issues (default true)' }),
  ),
  excludeClaimed: Schema.optionalKey(
    BooleanQuerySchema.annotate({ description: 'Skip issues currently held by a live lease (default false)' }),
  ),
  includeNotReady: Schema.optionalKey(
    BooleanQuerySchema.annotate({
      description:
        'Include issues that fail the definition-of-ready check, annotated with ' +
        'needsGrooming and missingCriteria (default false)',
    }),
  ),
  projectId: Schema.optionalKey(
    Schema.String.annotate({
      description: "Scope ranking to a single project's issues (default: workspace-wide, all visible projects)",
    }),
  ),
})

const decodeIssueId = Schema.decodeUnknownResult(IssueIdInput)

/**
 * Splits MCP-only `bodyChars` off the input; asks the service for bodies when it's set.
 *
 * @param {Record<string, unknown>} rest The arguments remaining after extracting other MCP-only controls.
 * @returns {ReturnType<typeof splitBodyChars>} The service arguments and the validated body preview length.
 */
const splitBodyChars = function splitBodyChars(rest: Record<string, unknown>): {
  rest: Record<string, unknown>
  bodyChars: number
} {
  const { bodyChars, ...others } = rest
  if (Predicate.isNullish(bodyChars)) {
    return fieldsInOrder([
      ['rest', others],
      ['bodyChars', NO_BODY_PREVIEW_CHARS],
    ])
  }
  if (
    !Predicate.isNumber(bodyChars) ||
    !Number.isInteger(bodyChars) ||
    bodyChars < NO_BODY_PREVIEW_CHARS ||
    bodyChars > LIST_BODY_MAX_CHARS
  ) {
    throw new ValidationError(
      validationIssues([], {
        bodyChars: [`must be an integer from ${NO_BODY_PREVIEW_CHARS} to ${LIST_BODY_MAX_CHARS}`],
      }),
    )
  }
  const previewChars = bodyChars
  return fieldsInOrder([
    ['rest', previewChars > NO_BODY_PREVIEW_CHARS ? { ...others, includeBody: true } : others],
    ['bodyChars', previewChars],
  ])
}

const withBodyPreview = function withBodyPreview(
  item: Record<string, unknown>,
  bodyChars: number,
): Record<string, unknown> {
  if (bodyChars <= NO_BODY_PREVIEW_CHARS) {
    return item
  }
  return { ...item, ...bodyPreview(item.body, bodyChars) }
}

export const issuesTools: MCPTool[] = [
  {
    name: 'list_issues',
    description: [
      'List issues in the workspace, optionally filtered by status, priority, project, or assignee. ',
      'Items omit `body` by default — pass bodyChars:N (max 1000) for a preview, or includeBody:true for whole bodies. Pass includeRollups:true ',
      'to attach a `rollup` (child status counts: total/byStatus/done/remaining) to each item ',
      '(a zero rollup is omitted unless verbose:true). ',
      OMISSION_NOTE,
    ].join(''),
    inputSchema: Schema.toJsonSchemaDocument(ListIssuesMcpSchema).schema,
    annotations: READ,
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { rest: shapeRest, ...shape } = splitShapeOpts(input)
        const { rest, bodyChars } = splitBodyChars(shapeRest)
        const result = yield* listIssues(ctx, rest)
        /*
         * The cursor is derived from the raw rows so a capped page can resume exactly
         * after its last kept item (PROJ-857's (created_at,id) compound cursor).
         */
        const raw = result.items
        const page = toPage(
          raw.map((issue) => shapeIssue(withBodyPreview(issue, bodyChars), shape)),
          result.nextCursor,
          Predicate.isNullish(result.total) ? undefined : { total: result.total },
        )
        return capPage(page, {
          cursorOf: (index) => {
            const row = raw.at(index)
            return Predicate.isNullish(row) ? undefined : `${row.created_at}:${row.id}`
          },
        })
      })
    },
  },
  {
    name: 'get_issue',
    description:
      `Get a single issue by ID or project key + number (e.g. "PROJ-42"). \`body\` is returned ` +
      `up to ${ISSUE_BODY_MAX_CHARS} chars; if it is longer the result has \`bodyTruncated:true\`, ` +
      `\`bodyTotalChars\` and \`next\` — pass \`next\` back as \`cursor\` for the rest. ${OMISSION_NOTE}`,
    inputSchema: Schema.toJsonSchemaDocument(GetIssueMcpSchema).schema,
    annotations: READ,
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { rest: shapeRest, ...shape } = splitShapeOpts(input)
        const { cursor, ...rest } = shapeRest as { cursor?: string } & Record<string, unknown>
        const issue = (yield* getIssue(ctx, rest)) as Record<string, unknown>
        const shaped = shapeIssue(issue, shape)
        if (!Predicate.isString(shaped.body)) {
          return shaped
        }
        // PROJ-892: a long body is windowed; \`next\` continues it.
        const bodyWindow = windowText(shaped.body, { cursor, max: ISSUE_BODY_MAX_CHARS })
        if (!isNonEmptyText(bodyWindow.next) && Predicate.isNullish(cursor)) {
          return shaped
        }
        return {
          ...shaped,
          body: bodyWindow.text,
          bodyTotalChars: bodyWindow.totalChars,
          ...(isNonEmptyText(bodyWindow.next) ? { bodyTruncated: true, next: bodyWindow.next } : undefined),
        }
      })
    },
  },
  {
    name: 'get_issues',
    description: [
      'Fetch up to 50 issues in one call, by ref (e.g. PROJ-42) and/or id. Cheaper than ',
      'repeated get_issue calls for triage. Items carry customFields but no rollup/links/',
      'assignee_name, and omit `body` unless includeBody:true. Returned in the order refs/ids ',
      "were given; `missing` lists (once each) any requested ref/id that didn't resolve or ",
      "isn't visible to you. ",
      OMISSION_NOTE,
    ].join(''),
    inputSchema: Schema.toJsonSchemaDocument(GetIssuesBatchMcpSchema).schema,
    annotations: READ,
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { rest: shapeRest, ...shape } = splitShapeOpts(input)
        const { rest, bodyChars } = splitBodyChars(shapeRest)
        const result = (yield* getIssuesBatch(ctx, rest)) as {
          items: Record<string, unknown>[]
          missing: string[]
        }
        return {
          items: result.items.map((item) => shapeIssue(withBodyPreview(item, bodyChars), shape)),
          missing: result.missing,
        }
      })
    },
  },
  {
    annotations: CREATE,
    description:
      'Create a new issue in a project. For an issue an agent should be able to pick up ' +
      'autonomously, the body should state acceptance criteria and scope (files/components) ' +
      "— see get_workflow's definition of ready. get_prioritized_issues excludes issues " +
      "missing these by default. Verification isn't part of the readiness bar (PROJ-738) — " +
      "it's required later, in the completionReport when entering review/done.",
    handler(input, ctx) {
      return createIssue(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(CreateIssueSchema).schema,
    name: 'create_issue',
  },
  {
    annotations: IDEMPOTENT_WRITE,
    description:
      'Update an issue — status, priority, title, body, assignee, or labels. Review gating: ' +
      'pass agentSessionId to identify yourself as an agent; entering in_review as ' +
      'an agent requires completionReport. Agents CAN transition directly to done (no human ' +
      "approval gate) — but if the completionReport.verification isn't externally checkable (no " +
      'CI run/PR/commit link), the issue is flagged needsAudit:true for after-the-fact human review.',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id } = yield* decodeEffectWith(decodeIssueId, input)
        const { id: _id, ...fields } = input
        return yield* updateIssue(ctx, id, fields)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(UpdateIssueMcpSchema).schema,
    name: 'update_issue',
  },
  {
    annotations: READ,
    description: 'Search issues by keyword in title or body',
    handler(input, ctx) {
      return Effect.gen(function* () {
        return toPage((yield* searchIssues(ctx, input)) as unknown[])
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(SearchIssuesInputSchema).schema,
    name: 'search_issues',
  },
  {
    annotations: DESTRUCTIVE,
    description: 'Delete an issue by ID or ref (e.g. PROJ-42)',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id } = yield* decodeEffectWith(decodeIssueId, input)
        return yield* deleteIssue(ctx, id)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(IssueIdInput).schema,
    name: 'delete_issue',
  },
  {
    annotations: READ,
    description:
      'Return open issues ranked by a composite score: link-network centrality (in-degree) + priority + ' +
      'inverse story points. Useful for deciding what to work on next. By default, issues that fail the ' +
      'definition-of-ready check (missing acceptance criteria or scope/files) are excluded. ' +
      'If none of the open issues pass, the ranked (not-ready) list is returned anyway with ' +
      '`degraded: true` on the response and `needsGrooming`/`missingCriteria` on each issue, rather than ' +
      'an empty array — empty otherwise means "no open work", which would be a lie.',
    handler(input, ctx) {
      return getPrioritizedIssues(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(GetPrioritizedIssuesMcpSchema).schema,
    name: 'get_prioritized_issues',
  },
]
