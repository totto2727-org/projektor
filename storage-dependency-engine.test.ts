import { describe, expect, test } from '@effect/vitest'
import { AlchemyContext, apply, AuthProviders, inMemoryState, Plan, Resource, Stack } from 'alchemy'
import { provideFreshArtifactStore } from 'alchemy/Artifacts'
import { evalStack } from 'alchemy/EvalStack'
import { layerNonInteractive } from 'alchemy/Interaction'
import * as Output from 'alchemy/Output'
import * as Provider from 'alchemy/Provider'
import { Data, Effect, Layer } from 'effect'

import { runNodeTestEffect } from '#tests/run-node-effect.ts'

const Database =
  Resource<
    Resource<
      'Fixture.Database',
      { migration: number },
      { databaseId: string; migrationsHashes: Record<string, string> }
    >
  >('Fixture.Database')
const Worker =
  Resource<Resource<'Fixture.Worker', { version: number; env: { ENVIRONMENT: string } }, { name: string }>>(
    'Fixture.Worker',
  )
const workers = ['Api', 'Core', 'Frontend']

const MigrationFailure = Data.TaggedError('MigrationFailure')<{ message: string }>
const fixtureProviders = (
  events: string[],
  scenario: string,
): Layer.Layer<typeof Database.Provider | typeof Worker.Provider> =>
  Layer.merge(
    Provider.succeed(Database, {
      stables: ['databaseId'],
      reconcile: ({ news }) =>
        Effect.gen(function* () {
          events.push('database:start')
          yield* Effect.sleep('10 millis')
          if (news.migration === 2 && scenario === 'migration fails') {
            return yield* Effect.fail(new MigrationFailure({ message: 'Fixture migration failed' }))
          }
          events.push('database:complete')
          return { databaseId: 'existing-database', migrationsHashes: { fixture: String(news.migration) } }
        }),
      delete: () => Effect.void,
    }),
    Provider.succeed(Worker, {
      reconcile: ({ id, news, olds, output }) =>
        Effect.sync(() => {
          expect(news.env.ENVIRONMENT).toBe('production')

          if (output && olds?.version === news.version && olds.env.ENVIRONMENT === news.env.ENVIRONMENT) {
            return output
          }
          events.push(id)
          return { name: id }
        }),
      delete: () => Effect.void,
    }),
  )

const workerVersion = (id: string, scenario: string, version: number): number =>
  id === 'Core' && scenario === 'Core is unchanged' ? 1 : version

const rejectionReason = (result: PromiseSettledResult<void>): unknown =>
  result.status === 'rejected' ? result.reason : undefined

describe('covers Cloudflare storage dependency propagation', () => {
  test.each(['all Workers update', 'Core is unchanged', 'migration fails'] as const)(
    'gates Worker updates on database reconciliation when %s',
    async (scenario) => {
      expect.hasAssertions()

      const events: string[] = []
      const state = inMemoryState()
      const providers = fixtureProviders(events, scenario)
      const deploy = async (version: number): Promise<void> => {
        const stack = Stack(
          'storage-dependency-test',
          { providers, state },
          Effect.gen(function* () {
            const database = yield* Database('Database', { migration: version })
            // Alchemy can resolve the stable databaseId before reconciliation ends.
            // The nonstable migrationsHashes output waits for the migration result.
            const env = { ENVIRONMENT: Output.map(() => 'production')(database.migrationsHashes) }
            yield* Effect.forEach(workers, (id) => Worker(id, { version: workerVersion(id, scenario, version), env }), {
              discard: true,
            })
            return database
          }),
        )
        const planned = evalStack(
          stack,
          (compiled) =>
            Effect.gen(function* () {
              const plan = yield* Plan.make(compiled)

              expect(events).toStrictEqual([])

              yield* apply(plan)
            }),
          { stage: 'fixture' },
        )
        const deployment = planned.pipe(
          // oxlint-disable-next-line rules/no-effect-provide -- Select the fixed local Alchemy mode for this fixture plan and apply.
          Effect.provideService(AlchemyContext, { dotAlchemy: '.alchemy', dev: false, adopt: false }),
          provideFreshArtifactStore,
          // oxlint-disable-next-line rules/no-effect-provide -- Keep both deployment steps inside the same isolated in-memory state.
          Effect.provide(state),
          // oxlint-disable-next-line rules/no-effect-provide -- The fixture providers must never load a real authentication provider.
          Effect.provideService(
            AuthProviders,
            // oxlint-disable-next-line rules/no-empty-object -- Alchemy's apply path requires an AuthProviders registry even though this fixture registers no providers.
            {},
          ),
          // oxlint-disable-next-line rules/no-effect-provide -- Simulate an explicitly noninteractive local deploy in the dependency engine test.
          Effect.provide(layerNonInteractive()),
        )
        return runNodeTestEffect(deployment)
      }

      await deploy(1)

      expect(events.slice(0, 2)).toStrictEqual(['database:start', 'database:complete'])
      expect(events.slice(2).toSorted()).toStrictEqual(workers)

      events.length = 0

      const [result] = await Promise.allSettled([deploy(2)])
      const { reason: expectedReason, ...expected } = {
        'migration fails': {
          reason: /Fixture migration failed/u,
          settlement: 'rejected',
          events: ['database:start'],
          workers: [],
        },
        'Core is unchanged': {
          reason: /^undefined$/u,
          settlement: 'fulfilled',
          events: ['database:start', 'database:complete'],
          workers: ['Api', 'Frontend'],
        },
        'all Workers update': {
          reason: /^undefined$/u,
          settlement: 'fulfilled',
          events: ['database:start', 'database:complete'],
          workers,
        },
      }[scenario]
      const reason: unknown = rejectionReason(result)

      expect(String(reason)).toMatch(expectedReason)
      expect({
        settlement: result.status,
        events: events.slice(0, 2),
        workers: events.slice(2).toSorted(),
      }).toStrictEqual(expected)
    },
  )
})
