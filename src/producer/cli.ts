/**
 * Test event producer.
 *
 *   produce settled  --bet b1 --player p1 --currency EUR --stake 10 --win 25 [--at 2026-12-01T10:00:00Z]
 *   produce rollback --bet b1 [--player p1]
 *   produce raw      --key bet.settled --body '{"oops":true}'          # exercise the DLQ
 *   produce random   [--bets 2000] [--players 150] [--rollback-rate 0.05] [--duplicate-rate 0.03]
 *                    [--shuffle] [--seed 42] [--verify-url http://app:3000]
 *
 * `random` computes the expected result itself (exact BigInt arithmetic) and, with --verify-url,
 * checks it against the API: the whole top plus every player's position/points via X-Player-Id.
 */
import { parseArgs } from 'node:util';
import { connect } from 'amqplib';
import { loadConfig } from '../config/config';
import { BET_ROLLBACK, BET_SETTLED } from '../events/bet-events';
import { assertTopology } from '../messaging/topology';
import { CurrencyRates } from '../rates/currency-rates';

interface Message {
  key: string;
  body: Record<string, unknown>;
}

async function publish(messages: Message[]): Promise<void> {
  const cfg = loadConfig({ ...process.env, DATABASE_URL: process.env.DATABASE_URL ?? 'unused' });
  const conn = await connect(cfg.rabbitUrl);
  const ch = await conn.createConfirmChannel();
  await assertTopology(ch, cfg);
  for (const m of messages) {
    const ok = ch.publish(cfg.exchange, m.key, Buffer.from(JSON.stringify(m.body)), {
      persistent: true,
      contentType: 'application/json',
      messageId: typeof m.body.betId === 'string' ? `${m.key}:${m.body.betId}` : undefined,
    });
    if (!ok) await new Promise((r) => ch.once('drain', r));
  }
  await ch.waitForConfirms();
  await conn.close();
  console.log(`published ${messages.length} message(s) to exchange "${cfg.exchange}"`);
}

// ---------- deterministic generator ----------
function rng(seed: number): () => number {
  // mulberry32
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Decimal string -> BigInt scaled by 10^scale (exact, no float). */
function scaled(dec: string, scale: number): bigint {
  const [int, frac = ''] = dec.split('.');
  if (frac.length > scale) throw new Error(`too many decimals in ${dec}`);
  return BigInt(int + frac.padEnd(scale, '0'));
}

interface Expected {
  playerId: string;
  points: number;
  position: number;
}

function generate(opts: {
  bets: number;
  players: number;
  rollbackRate: number;
  duplicateRate: number;
  shuffle: boolean;
  seed: number;
  rates: CurrencyRates;
  ratesRaw: Record<string, string>;
}): { messages: Message[]; expected: Expected[] } {
  const rand = rng(opts.seed);
  const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];
  const currencies = opts.rates.currencies();
  const run = Date.now().toString(36);
  const RATE_SCALE = 12;
  const AMOUNT_SCALE = 2;

  const totals = new Map<string, bigint>(); // USD * 10^(RATE_SCALE+AMOUNT_SCALE)
  const active = new Map<string, number>();
  const messages: Message[] = [];

  for (let i = 0; i < opts.bets; i++) {
    const playerId = `player-${String(1 + Math.floor(rand() * opts.players)).padStart(4, '0')}`;
    const currency = pick(currencies);
    const stakeCents = BigInt(100 + Math.floor(rand() * 50_000));
    const won = rand() < 0.45;
    const winCents = won ? (stakeCents * BigInt(110 + Math.floor(rand() * 400))) / 100n : 0n;
    const fmt = (c: bigint) => `${c / 100n}.${String(c % 100n).padStart(2, '0')}`;
    const body = {
      betId: `bet-${run}-${i}`,
      playerId,
      currency,
      stake: fmt(stakeCents),
      winAmount: fmt(winCents),
      settledAt: new Date(Date.now() - Math.floor(rand() * 86_400_000)).toISOString(),
    };
    messages.push({ key: BET_SETTLED, body });
    if (rand() < opts.duplicateRate) messages.push({ key: BET_SETTLED, body: { ...body } });

    const rolledBack = rand() < opts.rollbackRate;
    if (rolledBack) {
      messages.push({ key: BET_ROLLBACK, body: { betId: body.betId, playerId, rolledBackAt: new Date().toISOString() } });
      if (rand() < opts.duplicateRate) messages.push({ key: BET_ROLLBACK, body: { betId: body.betId } });
    } else {
      const usd = winCents * scaled(opts.ratesRaw[currency], RATE_SCALE);
      totals.set(playerId, (totals.get(playerId) ?? 0n) + usd);
      active.set(playerId, (active.get(playerId) ?? 0) + 1);
    }
  }

  if (opts.shuffle) {
    for (let i = messages.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [messages[i], messages[j]] = [messages[j], messages[i]];
    }
  }

  const divisor = 10n ** BigInt(RATE_SCALE + AMOUNT_SCALE);
  const standings = [...active.keys()]
    .map((playerId) => ({ playerId, points: Number((totals.get(playerId) ?? 0n) / divisor) }))
    .sort((a, b) => b.points - a.points || (a.playerId < b.playerId ? -1 : 1));
  const expected = standings.map((s) => ({
    ...s,
    position: 1 + standings.filter((o) => o.points > s.points).length,
  }));
  return { messages, expected };
}

async function verify(url: string, expected: Expected[], topSize: number, timeoutS: number): Promise<boolean> {
  const deadline = Date.now() + timeoutS * 1000;
  let lastDiff = '';
  while (Date.now() < deadline) {
    lastDiff = await diff(url, expected, topSize);
    if (!lastDiff) {
      console.log(`VERIFY OK: top-${Math.min(topSize, expected.length)} and ${expected.length} player positions match`);
      return true;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  console.error(`VERIFY FAILED after ${timeoutS}s:\n${lastDiff}`);
  return false;
}

async function diff(url: string, expected: Expected[], topSize: number): Promise<string> {
  const res = await fetch(`${url}/leaderboard`).catch(() => null);
  if (!res?.ok) return `GET /leaderboard failed`;
  const { top } = (await res.json()) as { top: Expected[] };
  const want = expected.slice(0, topSize);
  const got = top.map((t) => `${t.position}|${t.playerId}|${t.points}`).join('\n');
  const exp = want.map((t) => `${t.position}|${t.playerId}|${t.points}`).join('\n');
  if (got !== exp) return `top mismatch (got ${top.length} rows, expected ${want.length})`;
  for (const e of expected) {
    const r = await fetch(`${url}/leaderboard`, { headers: { 'X-Player-Id': e.playerId } });
    const { player } = (await r.json()) as { player: Expected };
    if (player.position !== e.position || player.points !== e.points) {
      return `player ${e.playerId}: got ${JSON.stringify(player)}, expected ${JSON.stringify(e)}`;
    }
  }
  return '';
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const { values: a } = parseArgs({
    args: rest,
    options: {
      bet: { type: 'string' },
      player: { type: 'string' },
      currency: { type: 'string', default: 'USD' },
      stake: { type: 'string', default: '10' },
      win: { type: 'string', default: '0' },
      at: { type: 'string' },
      key: { type: 'string' },
      body: { type: 'string' },
      bets: { type: 'string', default: '2000' },
      players: { type: 'string', default: '150' },
      'rollback-rate': { type: 'string', default: '0.05' },
      'duplicate-rate': { type: 'string', default: '0.03' },
      shuffle: { type: 'boolean', default: false },
      seed: { type: 'string', default: '42' },
      'verify-url': { type: 'string' },
      'verify-timeout': { type: 'string', default: '60' },
    },
  });
  const need = (v: string | undefined, name: string): string => {
    if (!v) throw new Error(`--${name} is required`);
    return v;
  };

  switch (command) {
    case 'settled':
      await publish([
        {
          key: BET_SETTLED,
          body: {
            betId: need(a.bet, 'bet'),
            playerId: need(a.player, 'player'),
            currency: a.currency,
            stake: a.stake,
            winAmount: a.win,
            settledAt: a.at ?? new Date().toISOString(),
          },
        },
      ]);
      break;
    case 'rollback':
      await publish([{ key: BET_ROLLBACK, body: { betId: need(a.bet, 'bet'), playerId: a.player } }]);
      break;
    case 'raw':
      await publish([{ key: need(a.key, 'key'), body: JSON.parse(need(a.body, 'body')) }]);
      break;
    case 'random': {
      const ratesFile = process.env.CURRENCY_RATES_FILE ?? 'config/currency-rates.json';
      const rates = CurrencyRates.fromFile(ratesFile);
      const ratesRaw = Object.fromEntries(rates.currencies().map((c) => [c, rates.usdRate(c)]));
      const { messages, expected } = generate({
        bets: Number(a.bets),
        players: Number(a.players),
        rollbackRate: Number(a['rollback-rate']),
        duplicateRate: Number(a['duplicate-rate']),
        shuffle: a.shuffle ?? false,
        seed: Number(a.seed),
        rates,
        ratesRaw,
      });
      await publish(messages);
      if (a['verify-url']) {
        const topSize = Number(process.env.LEADERBOARD_SIZE ?? 100);
        const ok = await verify(a['verify-url'], expected, topSize, Number(a['verify-timeout']));
        process.exitCode = ok ? 0 : 1;
      }
      break;
    }
    default:
      console.error('usage: produce <settled|rollback|raw|random> [options]  (see src/producer/cli.ts)');
      process.exitCode = 2;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
