import { readFileSync } from 'node:fs';
import { InvalidEventError } from '../events/bet-events';

const RATE_RE = /^(0|[1-9]\d*)(\.\d+)?$/;

/**
 * Rates from config: USD value of 1 unit of currency.
 * Values are kept as strings and multiplied in Postgres (numeric) to avoid float errors.
 */
export class CurrencyRates {
  private readonly rates: ReadonlyMap<string, string>;

  constructor(rates: Record<string, unknown>) {
    const map = new Map<string, string>();
    for (const [code, value] of Object.entries(rates)) {
      const s = typeof value === 'number' ? String(value) : value;
      if (typeof s !== 'string' || !RATE_RE.test(s) || Number(s) <= 0) {
        throw new Error(`Invalid USD rate for ${code}: ${String(value)}`);
      }
      if (!/^[A-Z]{3}$/.test(code)) throw new Error(`Invalid currency code in rates: ${code}`);
      map.set(code, s);
    }
    if (map.get('USD') !== undefined && Number(map.get('USD')) !== 1) {
      throw new Error('USD rate must be 1');
    }
    map.set('USD', '1');
    this.rates = map;
  }

  static fromFile(path: string): CurrencyRates {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { rates?: Record<string, unknown> };
    if (!parsed.rates || typeof parsed.rates !== 'object') {
      throw new Error(`Rates file ${path} must contain an object "rates"`);
    }
    return new CurrencyRates(parsed.rates);
  }

  /** USD rate; an unknown currency makes the event invalid (goes to the DLQ instead of awarding a guess). */
  usdRate(currency: string): string {
    const rate = this.rates.get(currency);
    if (rate === undefined) throw new InvalidEventError(`unknown currency ${currency}: no USD rate configured`);
    return rate;
  }

  currencies(): string[] {
    return [...this.rates.keys()];
  }
}
