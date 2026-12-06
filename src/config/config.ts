export interface AppConfig {
  port: number;
  databaseUrl: string;
  rabbitUrl: string;
  /** Topic exchange producers publish bet.settled / bet.rollback to. */
  exchange: string;
  queue: string;
  deadLetterExchange: string;
  deadLetterQueue: string;
  prefetch: number;
  ratesFile: string;
  leaderboardSize: number;
  /** Pause before requeueing a message after a transient error (DB down, etc.). */
  retryDelayMs: number;
}

export const APP_CONFIG = Symbol('APP_CONFIG');

function int(env: NodeJS.ProcessEnv, name: string, def: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`Env ${name} must be a positive integer, got "${raw}"`);
  return n;
}

function str(env: NodeJS.ProcessEnv, name: string, def?: string): string {
  const v = env[name] ?? def;
  if (!v) throw new Error(`Env ${name} is required`);
  return v;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return {
    port: int(env, 'PORT', 3000),
    databaseUrl: str(env, 'DATABASE_URL'),
    rabbitUrl: str(env, 'RABBITMQ_URL'),
    exchange: str(env, 'RABBITMQ_EXCHANGE', 'bets'),
    queue: str(env, 'RABBITMQ_QUEUE', 'tournament.bet-events'),
    deadLetterExchange: str(env, 'RABBITMQ_DLX', 'bets.dlx'),
    deadLetterQueue: str(env, 'RABBITMQ_DLQ', 'tournament.bet-events.dlq'),
    prefetch: int(env, 'RABBITMQ_PREFETCH', 20),
    ratesFile: str(env, 'CURRENCY_RATES_FILE', 'config/currency-rates.json'),
    leaderboardSize: int(env, 'LEADERBOARD_SIZE', 100),
    retryDelayMs: int(env, 'RETRY_DELAY_MS', 1000),
  };
}
