/**
 * End-to-end test of the whole application (AppModule): RabbitMQ event -> Postgres -> HTTP.
 * Run: docker compose --profile test run --rm tests
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { connect } from 'amqplib';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { runMigrations } from '../src/db/migrate';
import { BET_ROLLBACK, BET_SETTLED } from '../src/events/bet-events';
import { TEST_DB, TEST_RABBIT, configToEnv, deleteTopology, eventually, resetDb, testConfig } from './helpers';

const d = TEST_DB && TEST_RABBIT ? describe : describe.skip;

d('application e2e', () => {
  const cfg = testConfig({ leaderboardSize: 3 });
  const savedEnv = { ...process.env };
  let app: INestApplication;

  beforeAll(async () => {
    Object.assign(process.env, configToEnv(cfg));
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ logger: ['error'] });
    const ds = app.get(DataSource);
    await runMigrations(ds);
    await resetDb(ds);
    await app.init(); // starts the consumer
    await eventually(async () => (await request(app.getHttpServer()).get('/health')).status === 200, 15_000);
  });

  afterAll(async () => {
    await app?.close();
    await deleteTopology(TEST_RABBIT!, cfg).catch(() => undefined);
    process.env = savedEnv;
  });

  async function publish(events: [string, object][]) {
    const conn = await connect(TEST_RABBIT!);
    const ch = await conn.createConfirmChannel();
    for (const [key, body] of events) ch.publish(cfg.exchange, key, Buffer.from(JSON.stringify(body)));
    await ch.waitForConfirms();
    await conn.close();
  }

  const leaderboard = (playerId?: string) => {
    const req = request(app.getHttpServer()).get('/leaderboard');
    return (playerId ? req.set('X-Player-Id', playerId) : req).expect(200).then((r) => r.body);
  };

  const bet = (betId: string, playerId: string, currency: string, winAmount: string | number) => ({
    betId,
    playerId,
    currency,
    stake: 1,
    winAmount,
    settledAt: '2026-12-01T10:00:00Z',
  });

  it('builds the leaderboard from broker events', async () => {
    await publish([
      [BET_SETTLED, bet('e1', 'alice', 'EUR', '100')], // 108
      [BET_SETTLED, bet('e2', 'bob', 'USD', 108)], // 108, shares 1st place
      [BET_SETTLED, bet('e3', 'carol', 'RUB', '5000')], // 55
      [BET_SETTLED, bet('e4', 'dave', 'USD', '10')],
      [BET_SETTLED, bet('e5', 'erin', 'USD', '0')], // lost: a participant with 0
      [BET_SETTLED, bet('e6', 'frank', 'USD', '999')],
      [BET_ROLLBACK, { betId: 'e6' }], // rollback: frank drops out
      [BET_SETTLED, bet('e4', 'dave', 'USD', '10')], // duplicate
    ]);

    await eventually(async () => (await leaderboard('dave')).player.points === 10 && !(await leaderboard('frank')).player.position);

    const lb = await leaderboard('erin');
    expect(lb.top).toEqual([
      { position: 1, playerId: 'alice', points: 108 },
      { position: 1, playerId: 'bob', points: 108 },
      { position: 3, playerId: 'carol', points: 55 },
    ]); // LEADERBOARD_SIZE=3
    expect(lb.player).toEqual({ playerId: 'erin', position: 5, points: 0 });
    expect((await leaderboard('dave')).player).toEqual({ playerId: 'dave', position: 4, points: 10 });
    expect((await leaderboard('frank')).player).toEqual({ playerId: 'frank', position: null, points: 0 });
    expect((await leaderboard()).player).toBeNull();
  });

  it('reports healthy dependencies', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200);
    expect(res.body).toEqual({ status: 'ok', db: true, rabbit: true });
  });
});
