import { randomBytes } from 'node:crypto';
import { DataSource } from 'typeorm';
import { AppConfig } from '../src/config/config';
import { dataSourceOptions } from '../src/db/data-source-options';
import { Bet } from '../src/db/entities/bet.entity';
import { PlayerScore } from '../src/db/entities/player-score.entity';
import { runMigrations } from '../src/db/migrate';

export const TEST_DB = process.env.TEST_DATABASE_URL;
export const TEST_RABBIT = process.env.TEST_RABBITMQ_URL;

/** Polls check() until it returns a truthy value; fails on timeout. */
export async function eventually<T>(check: () => Promise<T | undefined | null | false>, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const v = await check();
      if (v) return v;
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`condition not met in ${timeoutMs}ms${lastError ? `: ${String(lastError)}` : ''}`);
}

/**
 * A unique topology per test suite: a service running alongside (docker compose up) consumes
 * tournament.bet-events and would otherwise steal the test messages.
 */
export function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const id = randomBytes(4).toString('hex');
  return {
    port: 0,
    databaseUrl: TEST_DB ?? '',
    rabbitUrl: TEST_RABBIT ?? '',
    exchange: `test.bets.${id}`,
    queue: `test.bet-events.${id}`,
    deadLetterExchange: `test.bets.dlx.${id}`,
    deadLetterQueue: `test.bet-events.dlq.${id}`,
    prefetch: 10,
    ratesFile: 'config/currency-rates.json',
    leaderboardSize: 100,
    retryDelayMs: 50,
    ...overrides,
  };
}

/** Config -> environment variables (to boot the whole AppModule). */
export function configToEnv(c: AppConfig): NodeJS.ProcessEnv {
  return {
    PORT: String(c.port || 3000),
    DATABASE_URL: c.databaseUrl,
    RABBITMQ_URL: c.rabbitUrl,
    RABBITMQ_EXCHANGE: c.exchange,
    RABBITMQ_QUEUE: c.queue,
    RABBITMQ_DLX: c.deadLetterExchange,
    RABBITMQ_DLQ: c.deadLetterQueue,
    RABBITMQ_PREFETCH: String(c.prefetch),
    CURRENCY_RATES_FILE: c.ratesFile,
    LEADERBOARD_SIZE: String(c.leaderboardSize),
    RETRY_DELAY_MS: String(c.retryDelayMs),
  };
}

export async function deleteTopology(rabbitUrl: string, c: AppConfig): Promise<void> {
  const { connect } = await import('amqplib');
  const conn = await connect(rabbitUrl);
  const ch = await conn.createChannel();
  await ch.deleteQueue(c.queue);
  await ch.deleteQueue(c.deadLetterQueue);
  await ch.deleteExchange(c.exchange);
  await ch.deleteExchange(c.deadLetterExchange);
  await conn.close();
}

/** Initialized and migrated DataSource on the test database. */
export async function createTestDataSource(poolSize = 30): Promise<DataSource> {
  const ds = await new DataSource(dataSourceOptions(TEST_DB!, poolSize)).initialize();
  await runMigrations(ds);
  return ds;
}

export async function resetDb(ds: DataSource): Promise<void> {
  await ds.getRepository(Bet).clear();
  await ds.getRepository(PlayerScore).clear();
}
