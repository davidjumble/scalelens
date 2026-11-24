import { HEAT_LEVELS, type HeatLevel } from './types';

/**
 * Maps demand / limit to a heat level:
 * < 0.25 great · < 0.5 good · < 0.8 worse · ≤ 1.0 reallyWorse · > 1.0 veryBad.
 * NaN is treated as "no information" and maps to great; Infinity maps to veryBad.
 */
export function heatFromRatio(ratio: number): HeatLevel {
  if (Number.isNaN(ratio) || ratio < 0.25) return 'great';
  if (ratio < 0.5) return 'good';
  if (ratio < 0.8) return 'worse';
  if (ratio <= 1.0) return 'reallyWorse';
  return 'veryBad';
}

/** 0 (great) … 4 (veryBad). */
export function heatRank(level: HeatLevel): number {
  return HEAT_LEVELS.indexOf(level);
}

/** Moves a level `steps` hotter (or cooler, if negative), clamped to the scale. */
export function shiftHeat(level: HeatLevel, steps: number): HeatLevel {
  const i = Math.min(HEAT_LEVELS.length - 1, Math.max(0, heatRank(level) + steps));
  return HEAT_LEVELS[i]!;
}

/** The hotter of two levels. */
export function maxHeat(a: HeatLevel, b: HeatLevel): HeatLevel {
  return heatRank(a) >= heatRank(b) ? a : b;
}

export const HEAT_LABEL: Readonly<Record<HeatLevel, string>> = {
  great: 'Great',
  good: 'Good',
  worse: 'Worse',
  reallyWorse: 'Really worse',
  veryBad: 'Very bad',
};

export const HEAT_EMOJI: Readonly<Record<HeatLevel, string>> = {
  great: '🔵',
  good: '🟢',
  worse: '🟡',
  reallyWorse: '🟠',
  veryBad: '🔴',
};

/** 1000 → "1,000". */
export function formatNumber(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}
