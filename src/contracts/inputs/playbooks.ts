import { Schema } from 'effect'

const MIN_TICKET_INTERVAL = 1
const TicketInterval = Schema.Int.check(Schema.isGreaterThanOrEqualTo(MIN_TICKET_INTERVAL, { message: 'must be >= 1' }))

export const ComposePlaybookParams = Schema.Struct({
  epicRef: Schema.String.annotate({ description: 'Epic ref, e.g. "PROJ-596"' }),
  variant: Schema.optionalKey(Schema.Literals(['bounded', 'full'])),
  reviewModel: Schema.optionalKey(Schema.String),
  cadence: Schema.optionalKey(TicketInterval),
  checkpointInterval: Schema.optionalKey(TicketInterval),
})

export const ComposePlaybookSchema = Schema.Struct({
  name: Schema.String.annotate({ description: 'Playbook name, e.g. "epic-goal"' }),
  params: ComposePlaybookParams,
})
