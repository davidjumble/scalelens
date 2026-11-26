/**
 * sqs-no-partial-batch
 *
 * Catches an exported SQS handler (see handlers.ts) that:
 *   (a) never reports partial batch failures: no return type mentioning SQSBatchResponse /
 *       batchItemFailures, no `return { batchItemFailures }` (or a local object / same-file helper
 *       that builds one), and no Powertools `processPartialResponse(...)`; or
 *   (b) throws on a single message's failure: a `throw` inside a per-message loop or callback
 *       (for/while, .forEach/.map/...) that isn't caught right there. One bad record fails the batch.
 *
 * Good (emits `great`): reports batchItemFailures and has no per-message throw.
 *
 * Deliberately misses: handlers that aren't exported (they aren't the Lambda entry point),
 * whole-batch validation throws at the top of the handler (they're not per message), and a
 * returned object built with a spread we can't see into (treated as fine, not flagged).
 *
 * Heat: blast radius. One failure retries all L messages:
 *   L ≤ 1 → good · ≤ 10 → worse · ≤ 100 → reallyWorse · > 100 → veryBad.
 * Range: the handler's signature.
 */
import * as ts from 'typescript';
import { calleeName, hasProperty, headerRange, isFunctionNode, isLoop, someDescendant, strip, walk, type FunctionNode } from '../ast';
import { bodyStart, findSqsHandlers } from '../handlers';
import { formatNumber } from '../heat';
import type { FunctionInfo } from '../ioGraph';
import { fixed, type Evaluation, type Rule, type RuleContext } from '../ruleContext';
import type { HeatLevel } from '../types';

const PER_ITEM_METHODS = new Set(['forEach', 'map', 'flatMap', 'filter', 'reduce', 'some', 'every', 'find']);

export function blastRadius(L: number): Evaluation {
  const heat: HeatLevel = L <= 1 ? 'good' : L <= 10 ? 'worse' : L <= 100 ? 'reallyWorse' : 'veryBad';
  const note = L <= 1 ? 'one message per invocation, so a failure retries only itself' : `one failure retries all ${formatNumber(L)} messages`;
  return { heat, note };
}

/** Does the function report partial batch failures? Follows same-file helpers up to 3 levels. */
export function reportsBatchFailures(ctx: RuleContext, fn: FunctionNode, depth = 0): boolean {
  if (depth > 3) return false;
  if (fn.type && /SQSBatchResponse|batchItemFailures/.test(fn.type.getText(ctx.sf))) return true;
  const body = fn.body;
  if (!body) return false;
  // Powertools batch utility builds the response for you.
  if (someDescendant(body, (n) => ts.isCallExpression(n) && calleeName(n) === 'processPartialResponse')) return true;
  const returned: ts.Expression[] = ts.isBlock(body) ? returnExpressions(body) : [body];
  return returned.some((e) => returnsFailures(ctx, fn, e, depth));
}

/** `return x` expressions belonging to this function (not to nested functions). */
function returnExpressions(body: ts.Block): ts.Expression[] {
  const out: ts.Expression[] = [];
  walk(body, (n) => {
    if (n !== body && isFunctionNode(n)) return false;
    if (ts.isReturnStatement(n) && n.expression) out.push(n.expression);
    return undefined;
  });
  return out;
}

function returnsFailures(ctx: RuleContext, fn: FunctionNode, e: ts.Expression, depth: number): boolean {
  let s = strip(e);
  if (ts.isAwaitExpression(s)) s = strip(s.expression);
  const obj = ts.isObjectLiteralExpression(s) ? s : ts.isIdentifier(s) ? localObject(fn, s.text) : undefined;
  // A spread we can't see into ('unknown') gets the benefit of the doubt.
  if (obj) return hasProperty(obj, 'batchItemFailures') !== 'no';
  // return buildBatchResponse(failures)
  if (ts.isCallExpression(s)) {
    const callee = strip(s.expression);
    if (ts.isIdentifier(callee)) return ctx.io.functionsNamed(callee.text).some((g) => reportsBatchFailures(ctx, g.node, depth + 1));
  }
  return false;
}

/** `const response = { ... }` declared inside this function. */
function localObject(fn: FunctionNode, name: string): ts.ObjectLiteralExpression | undefined {
  let found: ts.ObjectLiteralExpression | undefined;
  if (!fn.body) return undefined;
  walk(fn.body, (n) => {
    if (found || (n !== fn.body && isFunctionNode(n))) return false;
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name && n.initializer) {
      const init = strip(n.initializer);
      if (ts.isObjectLiteralExpression(init)) found = init;
    }
    return undefined;
  });
  return found;
}

/** A callback run once per item: records.forEach(r => ...), records.map(async r => ...). */
function isPerItemCallback(fn: FunctionNode): boolean {
  const call = fn.parent;
  if (!call || !ts.isCallExpression(call) || !call.arguments.includes(fn as ts.Expression)) return false;
  if (!PER_ITEM_METHODS.has(calleeName(call) ?? '')) return false;
  // Promise.allSettled(items.map(async i => { throw ... })) turns throws into results.
  const outer = call.parent;
  const settled = outer && ts.isCallExpression(outer) && calleeName(outer) === 'allSettled';
  return !settled;
}

/** A `throw` that escapes a per-message loop or callback inside the handler. */
export function perMessageThrow(ctx: RuleContext, f: FunctionInfo): ts.ThrowStatement | undefined {
  const body = f.node.body;
  if (!body) return undefined;
  let found: ts.ThrowStatement | undefined;
  walk(body, (n) => {
    if (found || (n !== body && ctx.io.functionsByNode.has(n))) return false;
    if (ts.isThrowStatement(n) && escapesPerMessageScope(n, f.node)) found = n;
    return undefined;
  });
  return found;
}

function escapesPerMessageScope(t: ts.ThrowStatement, handler: ts.Node): boolean {
  let child: ts.Node = t;
  for (let p = t.parent; p && p !== handler; child = p, p = p.parent) {
    if (ts.isTryStatement(p) && p.tryBlock === child && p.catchClause) return false; // caught right here
    if (isLoop(p) && p.statement === child) return true;
    if (isFunctionNode(p)) return isPerItemCallback(p);
  }
  return false;
}

export const sqsNoPartialBatch: Rule = (ctx) =>
  findSqsHandlers(ctx.io)
    .filter((f) => f.exported)
    .map((f) => {
      const range = headerRange(ctx.sf, f.declaration, bodyStart(f));
      const reports = reportsBatchFailures(ctx, f.node);
      const throws = perMessageThrow(ctx, f);

      if (reports && !throws) {
        return ctx.finding({
          ruleId: 'sqs-no-partial-batch',
          range,
          title: 'SQS handler reports partial batch failures',
          explanation:
            'Only the failed messages go back to the queue because the handler returns `batchItemFailures` ' +
            '(make sure ReportBatchItemFailures is enabled on the event source mapping).',
          evaluate: fixed('great', 'only failed messages are retried'),
        });
      }

      return ctx.finding({
        ruleId: 'sqs-no-partial-batch',
        range,
        title: reports ? "SQS handler throws on one message's failure" : "SQS handler doesn't return batchItemFailures",
        explanation:
          'Without partial batch responses, one failed message makes SQS redeliver the whole batch, including messages that already succeeded. ' +
          'At 10 messages that is a little duplicate work; at 1,000 a single bad record re-runs 999 good ones, and a poison message keeps failing the batch until it reaches the DLQ. ' +
          'Catch per-message errors and return `{ batchItemFailures }` with the failed messageIds.',
        evaluate: blastRadius,
      });
    });
