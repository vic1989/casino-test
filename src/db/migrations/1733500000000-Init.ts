import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Hand-written on purpose: CHECK constraints and the partial DESC index are part of the design,
 * and generated migrations would not express them.
 */
export class Init1733500000000 implements MigrationInterface {
  name = 'Init1733500000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE bets (
        bet_id         text PRIMARY KEY,
        player_id      text,
        currency       text,
        stake          numeric,
        win_amount     numeric,
        usd_rate       numeric,
        win_usd        numeric,
        settled_at     timestamptz,
        status         text NOT NULL CHECK (status IN ('settled', 'rolled_back')),
        rolled_back_at timestamptz,
        created_at     timestamptz NOT NULL DEFAULT now(),
        updated_at     timestamptz NOT NULL DEFAULT now(),
        -- either a tombstone (rollback before settlement) or a fully populated settled bet
        CONSTRAINT bets_settled_data CHECK (
          (settled_at IS NULL AND status = 'rolled_back')
          OR (settled_at IS NOT NULL AND player_id IS NOT NULL AND currency IS NOT NULL AND stake IS NOT NULL
              AND win_amount IS NOT NULL AND usd_rate IS NOT NULL AND win_usd IS NOT NULL)
        )
      )`);
    await q.query(`CREATE INDEX bets_player_id_idx ON bets (player_id)`);
    await q.query(`
      CREATE TABLE player_scores (
        player_id     text PRIMARY KEY,
        total_win_usd numeric NOT NULL DEFAULT 0,
        points        bigint  NOT NULL DEFAULT 0,
        active_bets   integer NOT NULL DEFAULT 0,
        updated_at    timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT player_scores_non_negative CHECK (total_win_usd >= 0 AND points >= 0 AND active_bets >= 0)
      )`);
    // Serves both the top-N scan and "count players with more points" for a player's position.
    await q.query(
      `CREATE INDEX player_scores_rank_idx ON player_scores (points DESC, player_id) WHERE active_bets > 0`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE player_scores`);
    await q.query(`DROP TABLE bets`);
  }
}
