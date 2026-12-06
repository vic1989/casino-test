import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { APP_CONFIG, AppConfig } from './config/config';
import { ConfigModule } from './config/config.module';
import { ENTITIES, dataSourceOptions } from './db/data-source-options';
import { HealthController } from './health/health.controller';
import { LeaderboardController } from './leaderboard/leaderboard.controller';
import { LeaderboardService } from './leaderboard/leaderboard.service';
import { BetEventsConsumer } from './messaging/bet-events.consumer';
import { CurrencyRates } from './rates/currency-rates';
import { ScoringService } from './scoring/scoring.service';

@Module({
  imports: [
    ConfigModule,
    TypeOrmModule.forRootAsync({
      inject: [APP_CONFIG],
      useFactory: (cfg: AppConfig) => dataSourceOptions(cfg.databaseUrl),
    }),
    TypeOrmModule.forFeature(ENTITIES),
  ],
  controllers: [LeaderboardController, HealthController],
  providers: [
    {
      provide: CurrencyRates,
      inject: [APP_CONFIG],
      useFactory: (cfg: AppConfig) => CurrencyRates.fromFile(cfg.ratesFile),
    },
    ScoringService,
    LeaderboardService,
    BetEventsConsumer,
  ],
})
export class AppModule {}
