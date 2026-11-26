import type { Rule } from '../ruleContext';
import { httpNoTimeout } from './httpNoTimeout';
import { sqsNoPartialBatch } from './sqsNoPartialBatch';
import { unboundedFanout } from './unboundedFanout';

export const ALL_RULES: readonly Rule[] = [unboundedFanout, httpNoTimeout, sqsNoPartialBatch];
