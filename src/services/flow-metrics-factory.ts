import { Effect } from 'effect'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { d1Queries } from '#db/reylo.ts'

import type { DataQueryError } from './errors.ts'
import fetchWindowCountsSql from './sql/fetch-window-counts.sql'

const NO_FACTORY_EVENTS = 0

interface FactoryHealth {
  leaseExpiries: number
  abandonedClaims: number
  gateRejections: number
  wipCapPressure: number
}

interface FactoryHealthWindow {
  createdUntil: number
  doneBefore: number | undefined
  projectId: string
  since: number
  until: number
  workspaceId: string
}

/*
 * PROJ-866: the four factory-health counts and the CFD's done-before-window count are
 * independent scalar COUNT(*)s, so they run as subqueries of one statement (anchored on
 * the project row) instead of five round trips that each fetched every matching row.
 */
export const fetchWindowCounts = function fetchWindowCounts(
  db: D1Database,
  window: FactoryHealthWindow,
): Effect.Effect<FactoryHealth & { doneBeforeWindow: number }, DataQueryError> {
  return d1Queries(db)
    .run('fetchWindowCounts', fetchWindowCountsSql, {
      createdUntil: window.createdUntil,
      doneBefore: window.doneBefore ?? Number.MIN_SAFE_INTEGER,
      projectId: window.projectId,
      since: window.since,
      until: window.until,
      workspaceId: window.workspaceId,
    })
    .pipe(
      Effect.map((row) =>
        fieldsInOrder([
          ['leaseExpiries', row?.leaseExpiries ?? NO_FACTORY_EVENTS],
          ['abandonedClaims', row?.abandonedClaims ?? NO_FACTORY_EVENTS],
          ['gateRejections', row?.gateRejections ?? NO_FACTORY_EVENTS],
          ['wipCapPressure', row?.wipCapPressure ?? NO_FACTORY_EVENTS],
          ['doneBeforeWindow', row?.doneBeforeWindow ?? NO_FACTORY_EVENTS],
        ]),
      ),
    )
}
