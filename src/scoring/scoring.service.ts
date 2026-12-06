import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { Bet } from '../db/entities/bet.entity';
import { PlayerScore } from '../db/entities/player-score.entity';
import { BetRollbackEvent, BetSettledEvent } from '../events/bet-events';
import { CurrencyRates } from '../rates/currency-rates';

export type SettledOutcome = 'applied' | 'duplicate' | 'already_rolled_back';
export type RollbackOutcome = 'applied' | 'rollback_before_settle' | 'duplicate';

/**
 * Awards and revokes points. Every event is a single transaction that changes both the bet journal (`bets`)
 * and the aggregate (`player_scores`). Idempotency and ordering rely on the uniqueness of bet_id:
 *  - a repeated settlement hits ON CONFLICT DO NOTHING (`orIgnore()`);
 *  - a rollback that arrives before its settlement inserts a tombstone, so the late settlement is ignored.
 * A settle/rollback race for the same bet in parallel consumers is resolved by INSERT ... ON CONFLICT waiting
 * for the competing insert of the same key to commit (READ COMMITTED); the next statement then sees its result.
 *
 * QueryBuilder rather than repository.save(): we need ON CONFLICT, RETURNING and atomic `col = col + x` updates,
 * which a read-modify-write through entities would turn into lost updates under concurrency.
 * Note: `.returning()` takes a raw string here. The array form is silently replaced by TypeORM's own
 * RETURNING of default columns, so `win_usd` would come back undefined.
 */
@Injectable()
export class ScoringService {
  private readonly log = new Logger(ScoringService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly rates: CurrencyRates,
  ) {}

  async applySettled(e: BetSettledEvent): Promise<SettledOutcome> {
    const usdRate = this.rates.usdRate(e.currency); // unknown currency -> InvalidEventError -> DLQ
    return this.dataSource.transaction(async (em) => {
      const inserted = await em
        .createQueryBuilder()
        .insert()
        .into(Bet)
        .values({
          betId: e.betId,
          playerId: e.playerId,
          currency: e.currency,
          stake: e.stake,
          winAmount: e.winAmount,
          usdRate,
          // multiplied by Postgres numeric: exact decimal arithmetic
          winUsd: () => 'CAST(:winAmount AS numeric) * CAST(:usdRate AS numeric)',
          settledAt: e.settledAt,
          status: 'settled',
        })
        .setParameters({ winAmount: e.winAmount, usdRate })
        .orIgnore()
        .returning('win_usd')
        .updateEntity(false)
        .execute();

      const row = (inserted.raw as { win_usd: string }[])[0];
      if (!row) return this.explainConflict(em, e);

      await this.adjustScore(em, e.playerId, row.win_usd, +1);
      return 'applied';
    });
  }

  async applyRollback(e: BetRollbackEvent): Promise<RollbackOutcome> {
    const rolledBackAt = e.rolledBackAt ?? new Date();
    return this.dataSource.transaction(async (em) => {
      // Try the tombstone first: if the bet does not exist yet, the rollback came before the settlement.
      // The order matters for the race with a concurrent settlement, see the class comment and DECISIONS.md.
      const tombstone = await em
        .createQueryBuilder()
        .insert()
        .into(Bet)
        .values({ betId: e.betId, playerId: e.playerId ?? null, status: 'rolled_back', rolledBackAt })
        .orIgnore()
        .returning('bet_id')
        .updateEntity(false)
        .execute();
      if ((tombstone.raw as unknown[]).length === 1) return 'rollback_before_settle';

      const updated = await em
        .createQueryBuilder()
        .update(Bet)
        .set({ status: 'rolled_back', rolledBackAt, updatedAt: () => 'now()' })
        .where('bet_id = :betId AND status = :status', { betId: e.betId, status: 'settled' })
        .returning('player_id, win_usd')
        .updateEntity(false)
        .execute();
      const row = (updated.raw as { player_id: string; win_usd: string }[])[0];
      if (!row) return 'duplicate';

      if (e.playerId !== undefined && e.playerId !== row.player_id) {
        this.log.warn(`rollback ${e.betId}: playerId ${e.playerId} != bet owner ${row.player_id}; rolled back by betId`);
      }
      await this.adjustScore(em, row.player_id, row.win_usd, -1);
      return 'applied';
    });
  }

  /** Atomically adds (+1) or removes (-1) one bet's USD win to/from the player's aggregate. */
  private async adjustScore(em: EntityManager, playerId: string, winUsd: string, direction: 1 | -1): Promise<void> {
    if (direction === 1) {
      await em.createQueryBuilder().insert().into(PlayerScore).values({ playerId }).orIgnore().execute();
    }
    const op = direction === 1 ? '+' : '-';
    await em
      .createQueryBuilder()
      .update(PlayerScore)
      .set({
        totalWinUsd: () => `total_win_usd ${op} CAST(:winUsd AS numeric)`,
        points: () => `floor(total_win_usd ${op} CAST(:winUsd AS numeric))`,
        activeBets: () => `active_bets ${op} 1`,
        updatedAt: () => 'now()',
      })
      .where('player_id = :playerId', { playerId })
      .setParameter('winUsd', winUsd)
      .execute();
  }

  private async explainConflict(em: EntityManager, e: BetSettledEvent): Promise<SettledOutcome> {
    const existing = await em.findOneBy(Bet, { betId: e.betId });
    if (existing?.status === 'rolled_back') return 'already_rolled_back';
    if (existing && (existing.playerId !== e.playerId || Number(existing.winAmount) !== Number(e.winAmount))) {
      // A redelivery with different content is a producer anomaly, not a correction: keep the first version, log loudly.
      this.log.warn(`bet ${e.betId} re-delivered with different payload; first version kept`);
    }
    return 'duplicate';
  }
}
