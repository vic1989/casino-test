import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { AppModule } from './app.module';
import { APP_CONFIG, AppConfig } from './config/config';
import { runMigrations } from './db/migrate';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  const log = new Logger('Bootstrap');
  // Migrations go before init(): the consumer starts in onApplicationBootstrap and needs the schema in place.
  const applied = await runMigrations(app.get(DataSource));
  applied.forEach((m) => log.log(`applied migration ${m.name}`));
  app.enableShutdownHooks();
  const config = app.get<AppConfig>(APP_CONFIG);
  await app.listen(config.port);
  log.log(`HTTP listening on :${config.port}`);
}

void bootstrap();
