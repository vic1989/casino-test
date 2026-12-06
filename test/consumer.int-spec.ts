/**
 * Consumer against real RabbitMQ + Postgres: ack/nack, DLQ, retry on transient errors,
 * reconnection and graceful shutdown.
 * Run: docker compose --profile test run --rm tests
 */
import { Channel, connect } from 'amqplib';
import { DataSource } from 'typeorm';
import { AppConfig } from '../src/config/config';
import { Bet } from '../src/db/entities/bet.entity';
import { PlayerScore } from '../src/db/entities/player-score.entity';
import { BET_ROLLBACK, BET_SETTLED } from '../src/events/bet-events';
import { BetEventsConsumer } from '../src/messaging/bet-events.consumer';
import { assertTopology } from '../src/messaging/topology';
import { CurrencyRates } from '../src/rates/currency-rates';
import { ScoringService } from '../src/scoring/scoring.service';
import { TEST_DB, TEST_RABBIT, createTestDataSource, deleteTopology, eventually, resetDb, testConfig } from './helpers';

type Conn = Awaited<ReturnType<typeof connect>>;
const d = TEST_DB && TEST_RABBIT ? describe : describe.skip;

d('BetEventsConsumer (RabbitMQ + Postgres)', () => {
  let ds: DataSource;
  let scoring: ScoringService;
  let pubConn: Conn;
  let pub: Channel;
  const cleanups: (() => Promise<unknown>)[] = [];

  beforeAll(async () => {
    ds = await createTestDataSource();
    scoring = new ScoringService(ds, new CurrencyRates({ EUR: '1.5' }));
    pubConn = await connect(TEST_RABBIT!);
    pub = await pubConn.createChannel();
  });

  beforeEach(() => resetDb(ds));

  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!().catch(() => undefined);
  });

  afterAll(async () => {
    await pubConn.close();
    await ds.destroy();
  });

  /** Starts a consumer on its own topology; everything is removed after the test. */
  async function start(scoringImpl: Partial<ScoringService> = scoring, overrides: Partial<AppConfig> = {}) {
    const cfg = testConfig(overrides);
    await assertTopology(pub, cfg);
    const consumer = new BetEventsConsumer(cfg, scoringImpl as ScoringService);
    consumer.onApplicationBootstrap();
    await eventually(async () => consumer.connected);
    cleanups.push(() => deleteTopology(TEST_RABBIT!, cfg));
    cleanups.push(() => consumer.onApplicationShutdown());
    const send = (key: string, body: unknown) =>
      pub.publish(cfg.exchange, key, Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)));
    const counts = async () => ({
      queue: (await pub.checkQueue(cfg.queue)).messageCount,
      dlq: (await pub.checkQueue(cfg.deadLetterQueue)).messageCount,
    });
    const dlqBodies = async () => {
      const bodies: string[] = [];
      for (let m = await pub.get(cfg.deadLetterQueue, { noAck: true }); m; m = await pub.get(cfg.deadLetterQueue, { noAck: true })) {
        bodies.push(m.content.toString());
      }
      return bodies;
    };
    return { cfg, consumer, send, counts, dlqBodies };
  }

  const pointsOf = async (playerId: string) => (await ds.getRepository(PlayerScore).findOneBy({ playerId }))?.points;
  const betExists = async (betId: string) => ds.getRepository(Bet).existsBy({ betId });

  const settled = (betId: string, playerId: string, winAmount: string, currency = 'USD') => ({
    betId,
    playerId,
    currency,
    stake: '1',
    winAmount,
    settledAt: '2026-12-01T10:00:00Z',
  });

  it('applies settled, ignores duplicates, applies rollback, acks everything', async () => {
    const { send, counts } = await start();
    send(BET_SETTLED, settled('b1', 'p1', '10', 'EUR')); // 15 USD
    send(BET_SETTLED, settled('b1', 'p1', '10', 'EUR')); // duplicate
    send(BET_SETTLED, settled('b2', 'p1', '5'));
    await eventually(async () => (await pointsOf('p1')) === 20);

    send(BET_ROLLBACK, { betId: 'b1' });
    await eventually(async () => (await pointsOf('p1')) === 5);
    await eventually(async () => {
      const c = await counts();
      return c.queue === 0 && c.dlq === 0;
    });
  });

  it('rollback before settled survives redelivery through the broker', async () => {
    const { send } = await start();
    send(BET_ROLLBACK, { betId: 'b1', playerId: 'p1' });
    await eventually(() => betExists('b1'));
    send(BET_SETTLED, settled('b1', 'p1', '100'));
    send(BET_SETTLED, settled('b2', 'p2', '1'));
    await eventually(async () => (await pointsOf('p2')) === 1); // the queue has been drained up to here
    expect(await pointsOf('p1')).toBeUndefined();
  });

  it.each([
    ['invalid JSON', BET_SETTLED, '{not json'],
    ['schema violation', BET_SETTLED, { betId: 'b1' }],
    ['unknown currency', BET_SETTLED, settled('b1', 'p1', '10', 'JPY')],
    ['rollback without betId', BET_ROLLBACK, { playerId: 'p1' }],
  ])('sends %s to DLQ without touching the DB', async (_name, key, body) => {
    const { send, dlqBodies } = await start();
    send(key, body);
    const bodies = await eventually(async () => {
      const b = await dlqBodies();
      return b.length ? b : undefined;
    });
    expect(bodies).toEqual([typeof body === 'string' ? body : JSON.stringify(body)]);
    expect(await ds.getRepository(Bet).count()).toBe(0);
  });

  it('sends unknown routing key to DLQ', async () => {
    const { cfg, dlqBodies } = await start();
    // straight into the queue (default exchange): routing key = queue name, not bet.*
    pub.sendToQueue(cfg.queue, Buffer.from(JSON.stringify(settled('b1', 'p1', '1'))));
    await eventually(async () => (await dlqBodies()).length === 1);
  });

  it('retries transient errors via requeue instead of DLQ', async () => {
    let calls = 0;
    const flaky: Partial<ScoringService> = {
      applySettled: async (e) => {
        calls++;
        if (calls <= 2) throw new Error('connection terminated');
        return scoring.applySettled(e);
      },
    };
    const { send, counts } = await start(flaky);
    send(BET_SETTLED, settled('b1', 'p1', '7'));
    await eventually(async () => (await pointsOf('p1')) === 7);
    expect(calls).toBe(3);
    expect(await counts()).toEqual({ queue: 0, dlq: 0 });
  });

  it('reconnects after the connection drops and keeps consuming', async () => {
    const { consumer, send } = await start();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (consumer as any).connection.close(); // simulate a dropped connection
    expect(consumer.connected).toBe(false);
    await eventually(async () => consumer.connected, 15_000);
    send(BET_SETTLED, settled('b1', 'p1', '3'));
    await eventually(async () => (await pointsOf('p1')) === 3);
  });

  it('graceful shutdown waits for in-flight messages and acks them', async () => {
    let release!: () => void;
    const started = new Promise<void>((r) => (release = r));
    const slow: Partial<ScoringService> = {
      applySettled: async (e) => {
        release();
        await new Promise((r) => setTimeout(r, 300));
        return scoring.applySettled(e);
      },
    };
    const { consumer, send, counts } = await start(slow);
    send(BET_SETTLED, settled('b1', 'p1', '9'));
    await started;
    await consumer.onApplicationShutdown();
    expect(await pointsOf('p1')).toBe(9);
    expect(await counts()).toEqual({ queue: 0, dlq: 0 }); // the ack went out before the connection closed
  });
});
