import { Schema } from 'effect'

import { NonNegativeInt, structInOrder } from './common.ts'

const HeatmapMode = Schema.Literals(['claims', 'contention']).annotate({
  description:
    '"claims" (default) sizes by file-claim volume; "contention" sizes by ' +
    'claim_conflicts — rejected/overridden claimFiles attempts, i.e. where the fleet queued up.',
})

export const GetCodeHeatmapSchema = structInOrder([
  ['projectId', Schema.NonEmptyString.annotate({ description: 'Project UUID' })],
  [
    'since',
    Schema.optionalKey(
      NonNegativeInt.annotate({ description: 'Only claims claimed at/after this epoch-seconds time' }),
    ),
  ],
  [
    'until',
    Schema.optionalKey(
      NonNegativeInt.annotate({ description: 'Only claims claimed at/before this epoch-seconds time' }),
    ),
  ],
  /*
   * Drill-down cursor: aggregate the next path segment under this directory. Root call
   * omits it (or passes "") to see top-level segments.
   */
  [
    'prefix',
    Schema.optionalKey(
      Schema.String.annotate({ description: 'Directory path to drill into; omit for the top-level segments' }),
    ),
  ],
  ['mode', Schema.optionalKey(HeatmapMode)],
])
