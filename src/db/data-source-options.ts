import { DataSourceOptions } from 'typeorm';
import { Bet } from './entities/bet.entity';
import { PlayerScore } from './entities/player-score.entity';
import { Init1733500000000 } from './migrations/1733500000000-Init';

export const ENTITIES = [Bet, PlayerScore];
export const MIGRATIONS = [Init1733500000000];

/** Explicit class lists (no globs) so the same options work from ts-node, jest and compiled dist. */
export function dataSourceOptions(url: string, poolSize = 20): DataSourceOptions {
  return {
    type: 'postgres',
    url,
    entities: ENTITIES,
    migrations: MIGRATIONS,
    migrationsTableName: 'typeorm_migrations',
    synchronize: false,
    poolSize,
  };
}
