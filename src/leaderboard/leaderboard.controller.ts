import { BadRequestException, Controller, Get, Headers } from '@nestjs/common';
import { Leaderboard, LeaderboardService } from './leaderboard.service';

@Controller('leaderboard')
export class LeaderboardController {
  constructor(private readonly leaderboard: LeaderboardService) {}

  /**
   * GET /leaderboard
   * Optional X-Player-Id header adds that player's standing to the response.
   */
  @Get()
  async get(@Headers('x-player-id') rawPlayerId?: string): Promise<Leaderboard> {
    const playerId = rawPlayerId?.trim();
    if (rawPlayerId !== undefined && (!playerId || playerId.length > 128)) {
      throw new BadRequestException('X-Player-Id must be a non-empty string up to 128 chars');
    }
    return this.leaderboard.get(playerId || undefined);
  }
}
