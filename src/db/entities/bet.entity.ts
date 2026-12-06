import { Column, Entity, PrimaryColumn } from 'typeorm';

export type BetStatus = 'settled' | 'rolled_back';

/**
 * Bet journal: the source of truth and the idempotency mechanism (bet_id is the PK).
 * A row with status='rolled_back' and settledAt = null is a tombstone: the rollback arrived before the settlement.
 * Money columns are `numeric` and mapped to strings on purpose: no float arithmetic anywhere.
 * The schema itself is owned by migrations (src/db/migrations), not by `synchronize`.
 */
@Entity({ name: 'bets' })
export class Bet {
  @PrimaryColumn({ name: 'bet_id', type: 'text' })
  betId!: string;

  @Column({ name: 'player_id', type: 'text', nullable: true })
  playerId!: string | null;

  @Column({ type: 'text', nullable: true })
  currency!: string | null;

  @Column({ type: 'numeric', nullable: true })
  stake!: string | null;

  @Column({ name: 'win_amount', type: 'numeric', nullable: true })
  winAmount!: string | null;

  /** USD rate at processing time, kept for audit and possible recalculation. */
  @Column({ name: 'usd_rate', type: 'numeric', nullable: true })
  usdRate!: string | null;

  @Column({ name: 'win_usd', type: 'numeric', nullable: true })
  winUsd!: string | null;

  @Column({ name: 'settled_at', type: 'timestamptz', nullable: true })
  settledAt!: Date | null;

  @Column({ type: 'text' })
  status!: BetStatus;

  @Column({ name: 'rolled_back_at', type: 'timestamptz', nullable: true })
  rolledBackAt!: Date | null;

  @Column({ name: 'created_at', type: 'timestamptz', default: () => 'now()' })
  createdAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz', default: () => 'now()' })
  updatedAt!: Date;
}
