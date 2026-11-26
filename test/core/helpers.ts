import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { analyse } from '../../src/core/analyse';
import { DEFAULT_CONFIG, mergeConfig, type PartialConfig } from '../../src/core/config';
import type { Finding, Range, RuleId } from '../../src/core/types';

export function readFixture(rel: string): string {
  return readFileSync(fileURLToPath(new URL(`../fixtures/${rel}`, import.meta.url)), 'utf8');
}

export interface Analysed {
  text: string;
  findings: Finding[];
  /** Findings for one rule. */
  rule(id: RuleId): Finding[];
  /** 0-based line of the `occurrence`-th line containing `needle`. */
  line(needle: string, occurrence?: number): number;
  /** Findings of a rule starting on the line containing `needle`. */
  at(id: RuleId, needle: string, occurrence?: number): Finding[];
  /** The source text covered by a range. */
  textOf(range: Range): string;
}

export function analyseText(text: string, fileName = 'x.ts', load = 100, config: PartialConfig = {}): Analysed {
  const cfg = Object.keys(config).length > 0 ? mergeConfig(config) : DEFAULT_CONFIG;
  const findings = analyse(text, fileName, cfg, load);
  const lines = text.split('\n');
  const line = (needle: string, occurrence = 0): number => {
    let seen = 0;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]!.includes(needle) && seen++ === occurrence) return i;
    }
    throw new Error(`No line #${occurrence} containing ${JSON.stringify(needle)}`);
  };
  return {
    text,
    findings,
    line,
    rule: (id) => findings.filter((f) => f.ruleId === id),
    at: (id, needle, occurrence) => findings.filter((f) => f.ruleId === id && f.range.startLine === line(needle, occurrence)),
    textOf: (r) => {
      if (r.startLine === r.endLine) return lines[r.startLine]!.slice(r.startCol, r.endCol);
      return [lines[r.startLine]!.slice(r.startCol), ...lines.slice(r.startLine + 1, r.endLine), lines[r.endLine]!.slice(0, r.endCol)].join('\n');
    },
  };
}

export function analyseFixture(rel: string, load = 100, config: PartialConfig = {}): Analysed {
  return analyseText(readFixture(rel), rel, load, config);
}

export const heats = (fs: Finding[]) => fs.map((f) => f.heat);
