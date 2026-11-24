import { describe, expect, it } from 'vitest';
import { formatNumber, heatFromRatio, heatRank, maxHeat, shiftHeat } from '../../src/core/heat';

describe('heatFromRatio', () => {
  it.each([
    [0, 'great'],
    [0.249, 'great'],
    [0.25, 'good'],
    [0.499, 'good'],
    [0.5, 'worse'],
    [0.799, 'worse'],
    [0.8, 'reallyWorse'],
    [1.0, 'reallyWorse'],
    [1.0001, 'veryBad'],
    [100, 'veryBad'],
    [Infinity, 'veryBad'],
    [NaN, 'great'],
  ] as const)('ratio %s → %s', (ratio, level) => {
    expect(heatFromRatio(ratio)).toBe(level);
  });
});

describe('heat helpers', () => {
  it('ranks levels from cool to hot', () => {
    expect(heatRank('great')).toBe(0);
    expect(heatRank('veryBad')).toBe(4);
  });

  it('shifts and clamps', () => {
    expect(shiftHeat('great', 1)).toBe('good');
    expect(shiftHeat('reallyWorse', 1)).toBe('veryBad');
    expect(shiftHeat('veryBad', 1)).toBe('veryBad');
    expect(shiftHeat('great', -1)).toBe('great');
  });

  it('takes the hotter level', () => {
    expect(maxHeat('good', 'worse')).toBe('worse');
    expect(maxHeat('veryBad', 'great')).toBe('veryBad');
  });

  it('formats numbers with thousands separators', () => {
    expect(formatNumber(10000)).toBe('10,000');
    expect(formatNumber(10)).toBe('10');
  });
});
