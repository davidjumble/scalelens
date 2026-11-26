import type * as ts from 'typescript';
import type { ScalelensConfig } from './config';
import { formatNumber } from './heat';
import type { IoGraph } from './ioGraph';
import type { Finding, HeatLevel, Range, RuleId } from './types';

/** A rule's verdict at one load level. */
export interface Evaluation {
  heat: HeatLevel;
  ratio?: number;
  /** Short, load-specific, e.g. "~1,000 concurrent requests vs ~100 rps limit". */
  note: string;
}

export interface FindingSpec {
  ruleId: RuleId;
  range: Range;
  /** Prefix for the squiggle message, e.g. "Unbounded fan-out". */
  title: string;
  explanation: string;
  /** Evaluated at the current load and at every configured load level (for the ladder). */
  evaluate: (load: number) => Evaluation;
}

/** Everything a rule needs, plus a per-analysis cache for facts shared between rules. */
export class RuleContext {
  private readonly memos = new Map<string, unknown>();

  constructor(
    readonly sf: ts.SourceFile,
    readonly io: IoGraph,
    readonly config: ScalelensConfig,
    readonly load: number,
  ) {}

  memo<T>(key: string, compute: () => T): T {
    if (!this.memos.has(key)) this.memos.set(key, compute());
    return this.memos.get(key) as T;
  }

  finding(spec: FindingSpec): Finding {
    const current = spec.evaluate(this.load);
    const finding: Finding = {
      ruleId: spec.ruleId,
      range: spec.range,
      heat: current.heat,
      message: `${spec.title}: ${current.note}.`,
      explanation: spec.explanation,
      ladder: this.config.loadLevels.map((load) => {
        const e = spec.evaluate(load);
        return { load, heat: e.heat, note: e.note };
      }),
    };
    if (current.ratio !== undefined) finding.ratio = current.ratio;
    return finding;
  }
}

export type Rule = (ctx: RuleContext) => Finding[];

/** A load-independent evaluation. */
export function fixed(heat: HeatLevel, note: string): (load: number) => Evaluation {
  return () => ({ heat, note });
}

/** 30000 → "30 s", 300 → "300 ms". */
export function formatMs(ms: number): string {
  return ms >= 1000 ? `${formatNumber(ms / 1000)} s` : `${formatNumber(ms)} ms`;
}
