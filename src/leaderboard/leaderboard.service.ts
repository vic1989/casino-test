import { Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThan, Repository } from 'typeorm';
import { APP_CONFIG, AppConfig } from '../config/config';
import { PlayerScore } from '../db/entities/player-score.entity';

export interface LeaderboardEntry {
  position: number;
  playerId: string;
  points: number;
}

export interface PlayerStanding {
  playerId: string;
  /** null: the player is not in the tournament (no counted bets). */
  position: number | null;
  points: number;
}

export interface Leaderboard {
  top: LeaderboardEntry[];
  player: PlayerStanding | null;
}

/** Only players with at least one settled, non-rolled-back bet take part. */
const PARTICIPANT = { activeBets: MoreThan(0) };

/**
 * Position is a standard competition rank: equal points share a place (1, 2, 2, 4).
 * Within a place rows are ordered by playerId so that the response is deterministic.
 */
@Injectable()
export class LeaderboardService {
  constructor(
    @InjectRepository(PlayerScore) private readonly scores: Repository<PlayerScore>,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async get(playerId?: string): Promise<Leaderboard> {
    const [top, player] = await Promise.all([this.top(), playerId ? this.standing(playerId) : Promise.resolve(null)]);
    return { top, player };
  }

  private async top(): Promise<LeaderboardEntry[]> {
    const rows = await this.scores.find({
      select: { playerId: true, points: true },
      where: PARTICIPANT,
      order: { points: 'DESC', playerId: 'ASC' },
      take: this.config.leaderboardSize,
    });
    // Ranking inside the first N rows is exact: everyone with more points is guaranteed to be among them.
    let position = 0;
    return rows.map((r, i) => {
      if (i === 0 || r.points !== rows[i - 1].points) position = i + 1;
      return { position, playerId: r.playerId, points: r.points };
    });
  }

  private async standing(playerId: string): Promise<PlayerStanding> {
    const me = await this.scores.findOneBy({ playerId, ...PARTICIPANT });
    if (!me) return { playerId, position: null, points: 0 };
    const ahead = await this.scores.countBy({ ...PARTICIPANT, points: MoreThan(me.points) });
    return { playerId, position: ahead + 1, points: me.points };
  }
}
