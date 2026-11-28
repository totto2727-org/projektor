const migrationSql = import.meta.glob<string>('#migrations/*.sql', { eager: true, import: 'default', query: '?raw' })

export const MIGRATIONS = Object.keys(migrationSql)
  .toSorted()
  .map((path) => migrationSql[path])
