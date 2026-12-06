import { DataSource, Migration } from 'typeorm';

/** Arbitrary but fixed advisory lock key: several replicas never apply migrations at the same time. */
const MIGRATION_LOCK_KEY = 727_001;

/**
 * TypeORM itself does not serialize concurrent `runMigrations` calls, so we hold a Postgres advisory lock
 * on a dedicated connection while migrations run (each one in its own transaction) on another.
 */
export async function runMigrations(dataSource: DataSource): Promise<Migration[]> {
  const lock = dataSource.createQueryRunner();
  await lock.connect();
  try {
    await lock.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    return await dataSource.runMigrations({ transaction: 'each' });
  } finally {
    await lock.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]).catch(() => undefined);
    await lock.release();
  }
}
