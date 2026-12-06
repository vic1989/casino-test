import type { Channel } from 'amqplib';
import { BET_ROLLBACK, BET_SETTLED } from '../events/bet-events';

export interface TopologyConfig {
  exchange: string;
  queue: string;
  deadLetterExchange: string;
  deadLetterQueue: string;
}

/**
 * Declared (idempotently) by both the consumer and the producer so that events are not lost
 * if the producer starts before the service.
 *
 *  bets (topic) --bet.settled / bet.rollback--> tournament.bet-events --nack(requeue=false)--> bets.dlx --> *.dlq
 */
export async function assertTopology(ch: Channel, cfg: TopologyConfig): Promise<void> {
  await ch.assertExchange(cfg.exchange, 'topic', { durable: true });
  await ch.assertExchange(cfg.deadLetterExchange, 'fanout', { durable: true });
  await ch.assertQueue(cfg.deadLetterQueue, { durable: true });
  await ch.bindQueue(cfg.deadLetterQueue, cfg.deadLetterExchange, '');
  await ch.assertQueue(cfg.queue, {
    durable: true,
    arguments: { 'x-dead-letter-exchange': cfg.deadLetterExchange },
  });
  await ch.bindQueue(cfg.queue, cfg.exchange, BET_SETTLED);
  await ch.bindQueue(cfg.queue, cfg.exchange, BET_ROLLBACK);
}
