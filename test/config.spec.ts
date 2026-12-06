import { loadConfig } from '../src/config/config';

const required = { DATABASE_URL: 'postgres://db', RABBITMQ_URL: 'amqp://mq' };

describe('loadConfig', () => {
  it('applies defaults', () => {
    expect(loadConfig(required)).toEqual({
      port: 3000,
      databaseUrl: 'postgres://db',
      rabbitUrl: 'amqp://mq',
      exchange: 'bets',
      queue: 'tournament.bet-events',
      deadLetterExchange: 'bets.dlx',
      deadLetterQueue: 'tournament.bet-events.dlq',
      prefetch: 20,
      ratesFile: 'config/currency-rates.json',
      leaderboardSize: 100,
      retryDelayMs: 1000,
    });
  });

  it('reads overrides', () => {
    const c = loadConfig({ ...required, PORT: '8080', LEADERBOARD_SIZE: '10', RABBITMQ_QUEUE: 'q' });
    expect(c).toMatchObject({ port: 8080, leaderboardSize: 10, queue: 'q' });
  });

  it.each(['DATABASE_URL', 'RABBITMQ_URL'])('requires %s', (name) => {
    expect(() => loadConfig({ ...required, [name]: undefined })).toThrow(name);
  });

  it.each(['0', '-1', '1.5', 'abc'])('rejects non-positive-integer %s', (v) => {
    expect(() => loadConfig({ ...required, LEADERBOARD_SIZE: v })).toThrow('LEADERBOARD_SIZE');
  });
});
