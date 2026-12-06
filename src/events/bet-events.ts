/**
 * Incoming event contract and validation.
 * Anything that fails validation is a permanent error: the message goes to the DLQ instead of looping in requeue.
 */
export const BET_SETTLED = 'bet.settled';
export const BET_ROLLBACK = 'bet.rollback';

export class InvalidEventError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidEventError';
  }
}

export interface BetSettledEvent {
  betId: string;
  playerId: string;
  currency: string;
  /** Decimal amounts are kept as strings to avoid float precision loss; Postgres numeric does the math. */
  stake: string;
  winAmount: string;
  settledAt: Date;
}

export interface BetRollbackEvent {
  betId: string;
  playerId?: string;
  rolledBackAt?: Date;
}

const ID_MAX_LEN = 128;
// Up to 18 integer and 10 fractional digits; no exponent, no sign.
const DECIMAL_RE = /^(0|[1-9]\d{0,17})(\.\d{1,10})?$/;
const CURRENCY_RE = /^[A-Z]{3}$/;

function asObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new InvalidEventError('event must be a JSON object');
  }
  return raw as Record<string, unknown>;
}

function id(obj: Record<string, unknown>, field: string): string {
  const v = obj[field];
  // Numeric ids are accepted (common with producers) but stored as strings.
  if (typeof v === 'number' && Number.isSafeInteger(v)) return String(v);
  if (typeof v !== 'string' || v.trim() === '' || v.length > ID_MAX_LEN) {
    throw new InvalidEventError(`${field} must be a non-empty string up to ${ID_MAX_LEN} chars`);
  }
  return v;
}

function decimal(obj: Record<string, unknown>, field: string): string {
  const v = obj[field];
  let s: string;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new InvalidEventError(`${field} must be finite`);
    s = String(v);
  } else if (typeof v === 'string') {
    s = v.trim();
  } else {
    throw new InvalidEventError(`${field} must be a number or decimal string`);
  }
  if (!DECIMAL_RE.test(s)) throw new InvalidEventError(`${field} must be a non-negative decimal, got "${String(v)}"`);
  return s;
}

function timestamp(obj: Record<string, unknown>, field: string, required: true): Date;
function timestamp(obj: Record<string, unknown>, field: string, required: false): Date | undefined;
function timestamp(obj: Record<string, unknown>, field: string, required: boolean): Date | undefined {
  const v = obj[field];
  if (v === undefined || v === null) {
    if (required) throw new InvalidEventError(`${field} is required`);
    return undefined;
  }
  if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) {
    throw new InvalidEventError(`${field} must be an ISO-8601 timestamp`);
  }
  return new Date(v);
}

export function parseBetSettled(raw: unknown): BetSettledEvent {
  const obj = asObject(raw);
  const currency = obj.currency;
  if (typeof currency !== 'string' || !CURRENCY_RE.test(currency.toUpperCase())) {
    throw new InvalidEventError('currency must be a 3-letter ISO code');
  }
  return {
    betId: id(obj, 'betId'),
    playerId: id(obj, 'playerId'),
    currency: currency.toUpperCase(),
    stake: decimal(obj, 'stake'),
    winAmount: decimal(obj, 'winAmount'),
    settledAt: timestamp(obj, 'settledAt', true),
  };
}

export function parseBetRollback(raw: unknown): BetRollbackEvent {
  const obj = asObject(raw);
  return {
    betId: id(obj, 'betId'),
    playerId: obj.playerId === undefined || obj.playerId === null ? undefined : id(obj, 'playerId'),
    rolledBackAt: timestamp(obj, 'rolledBackAt', false),
  };
}
