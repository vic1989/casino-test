import { InvalidEventError } from '../src/events/bet-events';
import { CurrencyRates } from '../src/rates/currency-rates';

describe('CurrencyRates', () => {
  it('returns configured rate and implicit USD=1', () => {
    const r = new CurrencyRates({ EUR: '1.08' });
    expect(r.usdRate('EUR')).toBe('1.08');
    expect(r.usdRate('USD')).toBe('1');
  });

  it('treats unknown currency as invalid event', () => {
    expect(() => new CurrencyRates({ EUR: '1.08' }).usdRate('JPY')).toThrow(InvalidEventError);
  });

  it.each([{ EUR: '0' }, { EUR: '-1' }, { EUR: 'abc' }, { eur: '1' }, { USD: '2' }])('rejects bad config %j', (cfg) => {
    expect(() => new CurrencyRates(cfg)).toThrow();
  });
});
