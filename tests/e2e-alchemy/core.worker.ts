import { makeWorkerBridge } from '@alchemy.run/cloudflare/Bridge'
import { WorkerEntrypoint } from 'cloudflare:workers'
import { Data, Iterable, Predicate } from 'effect'
import migrations from 'virtual:fixture-migrations'
import entrypoint from 'virtual:production-core-entrypoint'

import type { CoreEnvironment } from '#core/environment.ts'
import { FixtureInitialization } from '#tests/fixture-initialization.ts'
import { runInOrder } from '#tests/run-effect.ts'

const MigrationHistoryError = Data.TaggedError('MigrationHistoryError')<Readonly<{ message: string }>>

// Use the configured production module's default export, just like Alchemy's bundler.
const NativeCore = makeWorkerBridge(WorkerEntrypoint, {
  entrypoint,
  stack: { name: 'projektor-e2e', stage: 'test' },
})

const migrationsReady = new FixtureInitialization<{ migrations: number }>()

/** Acceptance-only entrypoint. Production Core never imports or applies migrations. */
// oxlint-disable-next-line import/no-default-export -- Workerd loads the test Core service class from the default export.
export default class FixtureCore extends NativeCore {
  // oxlint-disable-next-line rules/no-readonly -- Workerd owns the inherited read-only environment binding.
  declare public readonly env: CoreEnvironment
  public async initializeFixture(): Promise<{ migrations: number }> {
    return migrationsReady.run(async () => this.applyFixtureMigrations())
  }

  /**
   * Re-enter migration application without resetting the database or its ledger.
   *
   * @returns {Promise<{ migrations: number }>} The reported migration count after checking the existing fixture database again.
   */
  public async reinitializeFixture(): Promise<{ migrations: number }> {
    await this.initializeFixture()
    return this.applyFixtureMigrations()
  }

  private async applyFixtureMigrations(): Promise<{ migrations: number }> {
    const db = this.env.DB
    await db
      .prepare('CREATE TABLE IF NOT EXISTS __projektor_fixture_migrations (name TEXT PRIMARY KEY, hash TEXT NOT NULL)')
      .run()
    const applied = await db
      .prepare('SELECT name, hash FROM __projektor_fixture_migrations')
      .all<{ name: string; hash: string }>()
    const history = new Map(applied.results.map((row) => [row.name, row.hash]))
    const known = new Set(migrations.map((migration) => migration.name))
    Iterable.forEach(history.keys(), (name) => {
      if (!known.has(name)) {
        throw new MigrationHistoryError({ message: `Unknown fixture migration history: ${name}` })
      }
    })
    await runInOrder(migrations, async (migration) => {
      const previous = history.get(migration.name)
      if (Predicate.isNotNullish(previous)) {
        if (previous !== migration.hash) {
          throw new MigrationHistoryError({ message: `Changed fixture migration history: ${migration.name}` })
        }
      } else {
        // D1 batches commit each migration and its ledger row together or roll both back.
        await db.batch([
          ...migration.queries.map((query) => db.prepare(query)),
          db
            .prepare('INSERT INTO __projektor_fixture_migrations (name, hash) VALUES (?, ?)')
            .bind(migration.name, migration.hash),
        ])
      }
    })
    return { migrations: migrations.length }
  }
}
