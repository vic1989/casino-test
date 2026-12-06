import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { BetEventsConsumer } from '../messaging/bet-events.consumer';

@Controller('health')
export class HealthController {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly consumer: BetEventsConsumer,
  ) {}

  @Get()
  async check(): Promise<{ status: string; db: boolean; rabbit: boolean }> {
    const db = await this.dataSource.query('SELECT 1').then(() => true, () => false);
    const result = { status: db && this.consumer.connected ? 'ok' : 'degraded', db, rabbit: this.consumer.connected };
    if (result.status !== 'ok') throw new ServiceUnavailableException(result);
    return result;
  }
}
