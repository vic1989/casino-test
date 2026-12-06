import { InvalidEventError, parseBetRollback, parseBetSettled } from '../src/events/bet-events';

const valid = {
  betId: 'b1',
  playerId: 'p1',
  currency: 'eur',
  stake: 10,
  winAmount: '25.50',
  settledAt: '2026-12-01T10:00:00Z',
};

describe('parseBetSettled', () => {
  it('normalises a valid event', () => {
    expect(parseBetSettled(valid)).toEqual({
      betId: 'b1',
      playerId: 'p1',
      currency: 'EUR',
      stake: '10',
      winAmount: '25.50',
      settledAt: new Date('2026-12-01T10:00:00Z'),
    });
  });

  it('accepts numeric ids as strings', () => {
    expect(parseBetSettled({ ...valid, betId: 123, playerId: 7 })).toMatchObject({ betId: '123', playerId: '7' });
  });

  it.each([
    ['not an object', 'x'],
    ['array', []],
    ['missing betId', { ...valid, betId: undefined }],
    ['empty playerId', { ...valid, playerId: '  ' }],
    ['negative win', { ...valid, winAmount: -1 }],
    ['exponent', { ...valid, winAmount: '1e5' }],
    ['NaN stake', { ...valid, stake: 'abc' }],
    ['bad currency', { ...valid, currency: 'EURO' }],
    ['bad date', { ...valid, settledAt: 'yesterday' }],
    ['too many decimals', { ...valid, winAmount: '1.12345678901' }],
  ])('rejects %s', (_name, raw) => {
    expect(() => parseBetSettled(raw)).toThrow(InvalidEventError);
  });
});

describe('parseBetRollback', () => {
  it('requires only betId', () => {
    expect(parseBetRollback({ betId: 'b1' })).toEqual({ betId: 'b1', playerId: undefined, rolledBackAt: undefined });
  });

  it('rejects missing betId', () => {
    expect(() => parseBetRollback({ playerId: 'p1' })).toThrow(InvalidEventError);
  });
});
