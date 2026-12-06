import { Column, Entity, PrimaryColumn } from 'typeorm';
import { bigintToNumber } from '../transformers';

/**
 * Leaderboard aggregate, always updated in the same transaction as `bets`.
 * Invariant: totalWinUsd = sum(win_usd) and activeBets = count(*) over the player's settled bets;
 * points = floor(totalWinUsd).
 */
@Entity({ name: 'player_scores' })
export class PlayerScore {
  @PrimaryColumn({ name: 'player_id', type: 'text' })
  playerId!: string;

  @Column({ name: 'total_win_usd', type: 'numeric', default: 0 })
  totalWinUsd!: string;

  @Column({ type: 'bigint', default: 0, transformer: bigintToNumber })
  points!: number;

  /** Settled and not rolled back. 0 means the player is not in the tournament. */
  @Column({ name: 'active_bets', type: 'integer', default: 0 })
  activeBets!: number;

  @Column({ name: 'updated_at', type: 'timestamptz', default: () => 'now()' })
  updatedAt!: Date;
}
