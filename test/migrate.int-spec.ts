import { DataSource, MigrationInterface, QueryRunner } from 'typeorm';
import { dataSourceOptions } from '../src/db/data-source-options';
import { runMigrations } from '../src/db/migrate';
import { TEST_DB } from './helpers';

const d = TEST_DB ? describe : describe.skip;

class Broken1999999999999 implements MigrationInterface {
  name = 'Broken1999999999999';
  async up(q: QueryRunner): Promise<void> {
    await q.query('CREATE TABLE broken_tmp (id int)');
    await q.query('SELECT * FROM no_such_table');
  }
  async down(): Promise<void> {}
}

d('runMigrations', () => {
  let ds: DataSource;
  beforeAll(async () => {
    ds = await new DataSource(dataSourceOptions(TEST_DB!, 10)).initialize();
  });
  afterAll(() => ds.destroy());

  it('is idempotent and safe to run concurrently (advisory lock)', async () => {
    await Promise.all([runMigrations(ds), runMigrations(ds), runMigrations(ds)]);
    const rows = await ds.query("SELECT count(*)::int AS n FROM typeorm_migrations WHERE name = 'Init1733500000000'");
    expect(rows[0].n).toBe(1);
    expect(await runMigrations(ds)).toEqual([]);
  });

  it('rolls back a failing migration and does not record it', async () => {
    const opts = dataSourceOptions(TEST_DB!, 2);
    const broken = await new DataSource({ ...opts, migrations: [...(opts.migrations as []), Broken1999999999999] }).initialize();
    try {
      await expect(runMigrations(broken)).rejects.toThrow('no_such_table');
    } finally {
      await broken.destroy();
    }
    const rows = await ds.query(
      "SELECT to_regclass('broken_tmp') AS t, (SELECT count(*)::int FROM typeorm_migrations WHERE name = 'Broken1999999999999') AS n",
    );
    expect(rows[0]).toEqual({ t: null, n: 0 });
  });
});
