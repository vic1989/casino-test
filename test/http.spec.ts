/** HTTP layer without infrastructure: header validation, response shape, /health. */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { HealthController } from '../src/health/health.controller';
import { LeaderboardController } from '../src/leaderboard/leaderboard.controller';
import { LeaderboardService } from '../src/leaderboard/leaderboard.service';
import { BetEventsConsumer } from '../src/messaging/bet-events.consumer';

describe('HTTP', () => {
  let app: INestApplication;
  const leaderboard = { get: jest.fn() };
  const dataSource = { query: jest.fn() };
  const consumer = { connected: true };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [LeaderboardController, HealthController],
      providers: [
        { provide: LeaderboardService, useValue: leaderboard },
        { provide: DataSource, useValue: dataSource },
        { provide: BetEventsConsumer, useValue: consumer },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(() => app.close());

  beforeEach(() => {
    jest.resetAllMocks();
    leaderboard.get.mockResolvedValue({ top: [], player: null });
    dataSource.query.mockResolvedValue({ rows: [{ '?column?': 1 }] });
    consumer.connected = true;
  });

  describe('GET /leaderboard', () => {
    it('without header asks only for the top', async () => {
      const res = await request(app.getHttpServer()).get('/leaderboard').expect(200);
      expect(res.body).toEqual({ top: [], player: null });
      expect(leaderboard.get).toHaveBeenCalledWith(undefined);
    });

    it('passes trimmed X-Player-Id', async () => {
      leaderboard.get.mockResolvedValue({
        top: [{ position: 1, playerId: 'p1', points: 10 }],
        player: { playerId: 'p1', position: 1, points: 10 },
      });
      const res = await request(app.getHttpServer()).get('/leaderboard').set('X-Player-Id', ' p1 ').expect(200);
      expect(leaderboard.get).toHaveBeenCalledWith('p1');
      expect(res.body.player).toEqual({ playerId: 'p1', position: 1, points: 10 });
    });

    it.each([
      ['blank', '   '],
      ['too long', 'x'.repeat(129)],
    ])('rejects %s X-Player-Id with 400', async (_name, value) => {
      await request(app.getHttpServer()).get('/leaderboard').set('X-Player-Id', value).expect(400);
      expect(leaderboard.get).not.toHaveBeenCalled();
    });
  });

  describe('GET /health', () => {
    it('200 when db and rabbit are up', async () => {
      const res = await request(app.getHttpServer()).get('/health').expect(200);
      expect(res.body).toEqual({ status: 'ok', db: true, rabbit: true });
    });

    it('503 when db is down', async () => {
      dataSource.query.mockRejectedValue(new Error('ECONNREFUSED'));
      const res = await request(app.getHttpServer()).get('/health').expect(503);
      expect(res.body).toMatchObject({ status: 'degraded', db: false, rabbit: true });
    });

    it('503 when rabbit is disconnected', async () => {
      consumer.connected = false;
      const res = await request(app.getHttpServer()).get('/health').expect(503);
      expect(res.body).toMatchObject({ status: 'degraded', db: true, rabbit: false });
    });
  });
});
