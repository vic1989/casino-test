import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { Channel, ConsumeMessage, connect } from 'amqplib';
import { APP_CONFIG, AppConfig } from '../config/config';
import { BET_ROLLBACK, BET_SETTLED, InvalidEventError, parseBetRollback, parseBetSettled } from '../events/bet-events';
import { ScoringService } from '../scoring/scoring.service';
import { assertTopology } from './topology';

type Connection = Awaited<ReturnType<typeof connect>>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * amqplib consumer (not @nestjs/microservices: it expects its own {pattern, data} envelope,
 * while our events are bare JSON with the event type in the routing key).
 * Ack only after the transaction commits (at-least-once + idempotent processing = effectively once).
 */
@Injectable()
export class BetEventsConsumer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(BetEventsConsumer.name);
  private connection?: Connection;
  private channel?: Channel;
  private consumerTag?: string;
  private stopping = false;
  private inFlight = 0;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly scoring: ScoringService,
  ) {}

  get connected(): boolean {
    return this.channel !== undefined;
  }

  onApplicationBootstrap(): void {
    void this.connectWithRetry();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    try {
      if (this.channel && this.consumerTag) await this.channel.cancel(this.consumerTag);
      for (let i = 0; i < 100 && this.inFlight > 0; i++) await sleep(100); // let in-flight messages finish
      await this.connection?.close();
    } catch {
      /* connection already closed */
    }
  }

  private async connectWithRetry(): Promise<void> {
    while (!this.stopping) {
      try {
        await this.connect();
        return;
      } catch (err) {
        this.log.warn(`RabbitMQ connect failed: ${(err as Error).message}; retrying in 2s`);
        await sleep(2000);
      }
    }
  }

  private async connect(): Promise<void> {
    const connection = await connect(this.config.rabbitUrl);
    connection.on('error', (err) => this.log.error(`RabbitMQ connection error: ${err.message}`));
    connection.on('close', () => {
      this.channel = undefined;
      this.connection = undefined;
      if (!this.stopping) {
        this.log.warn('RabbitMQ connection closed; reconnecting');
        void this.connectWithRetry();
      }
    });
    const channel = await connection.createChannel();
    await assertTopology(channel, this.config);
    await channel.prefetch(this.config.prefetch);
    const { consumerTag } = await channel.consume(this.config.queue, (msg) => {
      if (msg) void this.handle(channel, msg);
    });
    this.connection = connection;
    this.channel = channel;
    this.consumerTag = consumerTag;
    this.log.log(`consuming ${this.config.queue} (prefetch ${this.config.prefetch})`);
  }

  private async handle(channel: Channel, msg: ConsumeMessage): Promise<void> {
    this.inFlight++;
    const key = msg.fields.routingKey;
    try {
      const outcome = await this.process(key, msg.content);
      this.log.debug?.(`${key} ${outcome}`);
      channel.ack(msg);
    } catch (err) {
      if (err instanceof InvalidEventError || err instanceof SyntaxError) {
        // Permanent error: retrying will not help -> DLQ (via x-dead-letter-exchange).
        this.log.warn(`rejecting ${key} to DLQ: ${err.message}; body=${msg.content.toString('utf8').slice(0, 500)}`);
        safe(() => channel.nack(msg, false, false));
      } else {
        // Transient error (DB etc.): requeue after a pause to avoid a hot loop.
        this.log.error(`failed to process ${key}, will retry: ${(err as Error).message}`);
        await sleep(this.config.retryDelayMs);
        safe(() => channel.nack(msg, false, true));
      }
    } finally {
      this.inFlight--;
    }
  }

  private async process(routingKey: string, content: Buffer): Promise<string> {
    const body: unknown = JSON.parse(content.toString('utf8'));
    switch (routingKey) {
      case BET_SETTLED:
        return this.scoring.applySettled(parseBetSettled(body));
      case BET_ROLLBACK:
        return this.scoring.applyRollback(parseBetRollback(body));
      default:
        throw new InvalidEventError(`unsupported routing key ${routingKey}`);
    }
  }
}

function safe(fn: () => void): void {
  try {
    fn();
  } catch {
    // channel closed: the broker requeues the unacked message itself
  }
}
