export type HeatLevel = 'great' | 'good' | 'worse' | 'reallyWorse' | 'veryBad';

/** Heat levels from coolest to hottest. Index = severity rank. */
export const HEAT_LEVELS: readonly HeatLevel[] = ['great', 'good', 'worse', 'reallyWorse', 'veryBad'];

export type RuleId =
  | 'unbounded-fanout'
  | 'http-no-timeout'
  | 'sqs-no-partial-batch'
  | 'swallowed-throttle'
  | 'unreachable-status-check'
  | 'in-handler-retry';

export const RULE_IDS: readonly RuleId[] = [
  'unbounded-fanout',
  'http-no-timeout',
  'sqs-no-partial-batch',
  'swallowed-throttle',
  'unreachable-status-check',
  'in-handler-retry',
];

/** 0-based, end-exclusive column (same convention as VS Code and the TS compiler). */
export interface Range {
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
}

export interface LadderStep {
  load: number;
  heat: HeatLevel;
  note: string;
}

export interface Finding {
  ruleId: RuleId;
  range: Range;
  heat: HeatLevel;
  /** demand / limit, when the rule is load-based. */
  ratio?: number;
  /** One line, shown in the squiggle. Describes the situation at the current load. */
  message: string;
  /** Why this breaks at scale, 1–3 sentences. */
  explanation: string;
  /** Heat at each configured load level, for the hover. */
  ladder: LadderStep[];
}
