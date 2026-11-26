/**
 * http-no-timeout
 *
 * Catches network calls with no timeout:
 *   - axios: no `timeout` in the request config, the axios.create() config, `<instance>.defaults.timeout`
 *     or `axios.defaults.timeout`. `timeout: 0` means "no timeout" in axios and counts as missing.
 *   - fetch: no `signal` in the init object (any signal counts, e.g. AbortSignal.timeout(5000)).
 *   - got:   no `timeout` in the options or the got.extend() config.
 *
 * Good (emits `great`): a timeout is present.
 *
 * Deliberately misses: options we can't see (a spread like `{ ...base }`, or a variable we can't
 * resolve to an object literal in this file); those calls get no finding rather than a guess.
 * A fetch `signal` from a plain AbortController is trusted to be aborted somewhere.
 *
 * Heat: load-independent. The worst case is the Lambda timeout, so the base level is
 * `reallyWorse`, escalated to `veryBad` when the call runs inside an unbounded fan-out (directly
 * or through functions the fan-out calls) or inside an in-handler retry loop: then many calls
 * can hang at once, or one hang is repeated.
 */
import * as ts from 'typescript';
import { getProperty, numericValue, rangeOf, type Tri } from '../ast';
import type { IoCall } from '../ioGraph';
import { fixed, formatMs, type Rule, type RuleContext } from '../ruleContext';
import { fanoutSites, namesCalledIn } from './unboundedFanout';

/** Is the call bounded by a timeout? 'unknown' when we can't see the options. */
export function timeoutState(ctx: RuleContext, io: IoCall): Tri {
  const g = ctx.io;
  const own = io.client === 'fetch' ? g.optionHas(io.options, 'signal') : explicitTimeout(ctx, io.options);
  if (own === 'yes') return 'yes';
  if (io.client === 'axios' && g.globalAxiosTimeout) return 'yes';
  const inst: Tri = io.instance ? (g.instances.get(io.instance)?.timeout ?? 'unknown') : 'no';
  if (inst === 'yes') return 'yes';
  return own === 'unknown' || inst === 'unknown' ? 'unknown' : 'no';
}

/** `timeout` present in the options, treating an explicit `timeout: 0` as absent. */
function explicitTimeout(ctx: RuleContext, options: ts.Expression | undefined): Tri {
  const state = ctx.io.optionHas(options, 'timeout');
  if (state !== 'yes') return state;
  const prop = getProperty(ctx.io.resolveObject(options)!, 'timeout');
  if (prop && ts.isPropertyAssignment(prop) && numericValue(prop.initializer) === 0) return 'no';
  return 'yes';
}

/**
 * Returns a function telling whether a call is amplified (run many times at once) by an
 * unbounded fan-out, and how: lexically inside the fan-out callback, or in a named function
 * the callback reaches through same-file calls.
 */
export function amplification(ctx: RuleContext): (call: ts.Node) => string | undefined {
  return ctx.memo('amplification', () => {
    const unbounded = fanoutSites(ctx).filter((s) => s.status === 'unbounded');
    const roots = new Set<string>();
    for (const s of unbounded) for (const n of namesCalledIn(ctx, s.callback)) roots.add(n);
    const viaFanout = ctx.io.reachableFrom(roots);

    return (call: ts.Node) => {
      if (unbounded.some((s) => isWithin(call, s.callback))) return 'inside an unbounded fan-out';
      const fn = ctx.io.namedFunctionOf(call);
      if (fn && viaFanout.has(fn.name)) return `in ${fn.name}(), which an unbounded fan-out calls`;
      return undefined;
    };
  });
}

function isWithin(node: ts.Node, ancestor: ts.Node): boolean {
  for (let p: ts.Node | undefined = node; p; p = p.parent) if (p === ancestor) return true;
  return false;
}

export const httpNoTimeout: Rule = (ctx) => {
  const T = ctx.config.lambda.timeoutMs;
  const amplified = amplification(ctx);

  return ctx.io.ioCalls.flatMap((io) => {
    const state = timeoutState(ctx, io);
    if (state === 'unknown') return [];
    const range = rangeOf(ctx.sf, io.call.expression);

    if (state === 'yes') {
      return [
        ctx.finding({
          ruleId: 'http-no-timeout',
          range,
          title: 'HTTP call with a timeout',
          explanation: "A timeout bounds how long a slow downstream can hold this call, so one bad dependency can't eat the whole Lambda budget.",
          evaluate: fixed('great', 'bounded by a timeout'),
        }),
      ];
    }

    const reason = amplified(io.call);
    const how = io.client === 'fetch' ? 'pass `signal: AbortSignal.timeout(ms)`' : 'set `timeout`';
    return [
      ctx.finding({
        ruleId: 'http-no-timeout',
        range,
        title: 'HTTP call without a timeout',
        explanation:
          `Without a timeout, a slow or stuck downstream holds this request open until the Lambda itself times out (${formatMs(T)}), ` +
          `failing the whole batch. ${reason ? 'Because many of these run at once, they all hang together. ' : ''}Fix: ${how}.`,
        evaluate: reason
          ? fixed('veryBad', `no timeout, ${reason}: every call in flight can hang for up to ${formatMs(T)}`)
          : fixed('reallyWorse', `no timeout: can hang until the Lambda times out (${formatMs(T)})`),
      }),
    ];
  });
};
