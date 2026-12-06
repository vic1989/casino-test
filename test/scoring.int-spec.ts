/**
 * Integration tests on a real Postgres (TEST_DATABASE_URL).
 * Run: docker compose --profile test run --rm tests
 */
import { DataSource } from 'typeorm';
import { AppConfig } from '../src/config/config';
import { PlayerScore } from '../src/db/entities/player-score.entity';
import { BetSettledEvent } from '../src/events/bet-events';
import { LeaderboardService } from '../src/leaderboard/leaderboard.service';
import { CurrencyRates } from '../src/rates/currency-rates';
import { ScoringService } from '../src/scoring/scoring.service';
import { TEST_DB, createTestDataSource, resetDb } from './helpers';

const d = TEST_DB ? describe : describe.skip;

d('scoring + leaderboard (Postgres)', () => {
  let ds: DataSource;
  let scoring: ScoringService;
  let leaderboard: LeaderboardService;
  let seq = 0;

  const settled = (playerId: string, winAmount: string, currency = 'USD', betId = `b${++seq}`): BetSettledEvent => ({
    betId,
    playerId,
    currency,
    stake: '1',
    winAmount,
    settledAt: new Date(),
  });

  beforeAll(async () => {
    ds = await createTestDataSource();
    scoring = new ScoringService(ds, new CurrencyRates({ EUR: '1.1', RUB: '0.011' }));
    leaderboard = new LeaderboardService(ds.getRepository(PlayerScore), { leaderboardSize: 3 } as AppConfig);
  });

  beforeEach(() => resetDb(ds));

  afterAll(() => ds.destroy());

  const points = async (playerId: string) => (await leaderboard.get(playerId)).player;

  it('converts currency and floors the accumulated total, not each bet', async () => {
    await scoring.applySettled(settled('p1', '10', 'EUR')); // 11.0 USD
    await scoring.applySettled(settled('p1', '0.6')); // 11.6
    await scoring.applySettled(settled('p1', '0.6')); // 12.2
    await scoring.applySettled(settled('p1', '9000', 'RUB')); // 99 -> 111.2
    expect(await points('p1')).toEqual({ playerId: 'p1', position: 1, points: 111 });
  });

  it('counts a duplicated settled event once', async () => {
    const e = settled('p1', '50');
    expect(await scoring.applySettled(e)).toBe('applied');
    expect(await scoring.applySettled(e)).toBe('duplicate');
    expect((await points('p1'))?.points).toBe(50);
  });

  it('rollback after settle removes points; repeated rollback is a no-op', async () => {
    const e = settled('p1', '50');
    await scoring.applySettled(e);
    await scoring.applySettled(settled('p1', '7'));
    expect(await scoring.applyRollback({ betId: e.betId })).toBe('applied');
    expect(await scoring.applyRollback({ betId: e.betId })).toBe('duplicate');
    expect((await points('p1'))?.points).toBe(7);
  });

  it('rollback before settle wins: late settle is ignored', async () => {
    const e = settled('p1', '50');
    expect(await scoring.applyRollback({ betId: e.betId, playerId: 'p1' })).toBe('rollback_before_settle');
    expect(await scoring.applySettled(e)).toBe('already_rolled_back');
    expect(await points('p1')).toEqual({ playerId: 'p1', position: null, points: 0 });
  });

  it('player with all bets rolled back leaves the leaderboard', async () => {
    const e = settled('p1', '50');
    await scoring.applySettled(e);
    await scoring.applyRollback({ betId: e.betId });
    expect((await leaderboard.get()).top).toEqual([]);
    expect((await points('p1'))?.position).toBeNull();
  });

  it('losing bets make a participant with 0 points', async () => {
    await scoring.applySettled(settled('loser', '0'));
    await scoring.applySettled(settled('winner', '5'));
    expect((await leaderboard.get()).top).toEqual([
      { position: 1, playerId: 'winner', points: 5 },
      { position: 2, playerId: 'loser', points: 0 },
    ]);
  });

  it('ranks ties with shared positions and limits the top', async () => {
    await scoring.applySettled(settled('a', '10'));
    await scoring.applySettled(settled('c', '20'));
    await scoring.applySettled(settled('b', '20'));
    await scoring.applySettled(settled('d', '5'));
    const lb = await leaderboard.get('d');
    expect(lb.top).toEqual([
      { position: 1, playerId: 'b', points: 20 },
      { position: 1, playerId: 'c', points: 20 },
      { position: 3, playerId: 'a', points: 10 },
    ]);
    expect(lb.player).toEqual({ playerId: 'd', position: 4, points: 5 });
    expect((await leaderboard.get('nobody')).player).toEqual({ playerId: 'nobody', position: null, points: 0 });
  });

  it('stays consistent under concurrent settle/rollback/duplicates of the same bets', async () => {
    const bets = Array.from({ length: 200 }, (_, i) => settled(`p${i % 5}`, '10', 'USD', `race-${i}`));
    const ops: Promise<unknown>[] = [];
    for (const [i, b] of bets.entries()) {
      ops.push(scoring.applySettled(b), scoring.applySettled(b));
      if (i % 2 === 0) ops.push(scoring.applyRollback({ betId: b.betId }), scoring.applyRollback({ betId: b.betId }));
    }
    // shuffle the start order
    await Promise.all(ops.sort(() => Math.random() - 0.5));

    // each player: 40 bets, 20 rolled back -> 20 * 10 = 200
    for (let p = 0; p < 5; p++) expect((await points(`p${p}`))?.points).toBe(200);
    // the aggregate must match the journal
    const mismatches = await ds.query(
      `SELECT ps.player_id FROM player_scores ps
       JOIN (SELECT player_id, sum(win_usd) s, count(*) c FROM bets WHERE status = 'settled' GROUP BY player_id) b
         USING (player_id)
       WHERE ps.total_win_usd <> b.s OR ps.active_bets <> b.c`,
    );
    expect(mismatches).toEqual([]);
  });
});
