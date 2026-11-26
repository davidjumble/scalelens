import { parseSource } from './ast';
import { DEFAULT_CONFIG, type ScalelensConfig } from './config';
import { buildIoGraph } from './ioGraph';
import { RuleContext } from './ruleContext';
import { ALL_RULES } from './rules';
import type { Finding } from './types';

/**
 * Analyses one file and returns its findings, sorted by position.
 * `load` is messages per Lambda invocation. Pure: no I/O, no VS Code.
 * Throws only on internal bugs; callers in the editor catch and log.
 */
export function analyse(
  sourceText: string,
  fileName: string,
  config: ScalelensConfig = DEFAULT_CONFIG,
  load: number = config.defaultLoad,
): Finding[] {
  const sf = parseSource(sourceText, fileName);
  const ctx = new RuleContext(sf, buildIoGraph(sf), config, load);
  const findings = ALL_RULES.flatMap((rule) => rule(ctx));
  return findings.sort(
    (a, b) =>
      a.range.startLine - b.range.startLine ||
      a.range.startCol - b.range.startCol ||
      a.ruleId.localeCompare(b.ruleId),
  );
}

export type { Finding, HeatLevel, RuleId, Range } from './types';
export type { ScalelensConfig } from './config';
