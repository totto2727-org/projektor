import { Effect, Schema } from 'effect'

import { NumberQuerySchema, UuidSchema, structInOrder } from './common.ts'

export const MAX_MESSAGE_LENGTH = 5000
const MIN_PAGE_SIZE = 1
const MAX_PAGE_SIZE = 100
const DEFAULT_PAGE_SIZE = 50

const MessageScope = Schema.String.check(
  Schema.makeFilter((scope) =>
    scope === 'workspace' || /^issue:[0-9a-f-]{36}$/u.test(scope)
      ? undefined
      : 'scope must be "workspace" or "issue:<uuid>"',
  ),
)
const MessageBody = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_MESSAGE_LENGTH))
const MessageLimit = NumberQuerySchema.check(
  Schema.isGreaterThanOrEqualTo(MIN_PAGE_SIZE),
  Schema.isLessThanOrEqualTo(MAX_PAGE_SIZE),
)
  .annotate({ description: 'Max messages to return (1–100, default 50)' })
  .pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_PAGE_SIZE)))

export const PostMessageSchema = structInOrder([
  [
    'scope',
    MessageScope.annotate({
      description: 'Channel scope: "workspace" for the workspace-wide channel, or "issue:<uuid>" for an issue channel',
    }),
  ],
  [
    'agentId',
    Schema.optionalKey(UuidSchema.annotate({ description: 'Agent session UUID posting the message (optional)' })),
  ],
  ['body', MessageBody.annotate({ description: 'Message body (1–5000 characters)' })],
])

export const ListMessagesSchema = structInOrder([
  ['scope', MessageScope.annotate({ description: 'Channel scope: "workspace" or "issue:<uuid>"' })],
  // Opaque composite cursor: "createdAt:id" — stable across same-second inserts
  [
    'cursor',
    Schema.optionalKey(
      Schema.String.annotate({ description: "Pass the previous page's `nextCursor` unchanged, if present" }),
    ),
  ],
  ['limit', MessageLimit],
])
