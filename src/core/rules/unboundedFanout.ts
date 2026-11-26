/**
 * unbounded-fanout
 *
 * Catches: Promise.all / allSettled / any / race whose first argument is `x.map(cb)` or
 * `Array.from(x, cb)` (directly, or via a same-file `const promises = x.map(cb)`), where `cb`
 * does network I/O directly or calls an I/O function. Every item becomes a request at once.
 * Also catches the hand-written versions of the same thing:
 *   - `const ps = []; for (...) ps.push(io()); await Promise.all(ps)` (push inside a loop)
 *   - `items.forEach(async (i) => await io(i))`: fire-and-forget, nothing even awaits it
 *
 * Not a problem (emits `great`):
 *   - the I/O inside cb is wrapped in a limiter call: limit(() => ...), limiter(...), pLimit(n)(...),
 *     queue.add(...), bottleneck.schedule(...), or anything whose name says limit/throttle/queue
 *   - the source array is chunked first: chunk(items, n).map(...), or
 *     `for (const batch of chunk(items, n)) await Promise.all(batch.map(...))`
 *
 * Deliberately misses:
 *   - other unawaited fan-out (`for (const i of items) void fetch(i)`)
 *   - limiters defined elsewhere and referenced indirectly (`items.map(limitedFetch)`)
 *   - the *size* of a limiter or chunk: any limiter counts as good, even pLimit(10_000)
 *   - where the array comes from: we assume roughly one item per message
 *
 * Heat: concurrent calls ≈ load L, ratio = L / downstream.rateLimitRps.
 */
import * as ts from 'typescript';
import { calleeName, dottedName, enclosingFunctions, isFunctionNode, isLoop, rangeOf, strip, walk } from '../ast';
import { formatNumber, heatFromRatio } from '../heat';
import { fixed, type Rule, type RuleContext } from '../ruleContext';

const COMBINATORS = new Set(['Promise.all', 'Promise.allSettled', 'Promise.any', 'Promise.race']);

/** Identifiers that suggest a concurrency limiter: limit, pLimit, limiter, throttle, queue, ... */
const LIMITER_NAME = /limit|throttl|semaphore|mutex|queue|bottleneck/i;
/** Methods that submit work to a limiter/queue: queue.add(fn), limiter.schedule(fn), ... */
const LIMITER_METHODS = new Set(['add', 'addAll', 'schedule', 'wrap', 'run', 'runExclusive', 'submit', 'enqueue', 'push']);
/** chunk(...), chunkArray(...), _.chunk(...), batch(...), batches(...) */
const CHUNK_NAME = /^(chunk|batch)/i;

export type FanoutStatus = 'unbounded' | 'limited' | 'chunked';

export type FanoutKind = 'combinator' | 'push' | 'forEach';

export interface FanoutSite {
  kind: FanoutKind;
  /** The Promise.xxx(...) call, or the x.forEach(...) call. */
  call: ts.CallExpression;
  /** x.map(cb), Array.from(x, cb), ps.push(io) or x.forEach(cb). */
  mapCall: ts.CallExpression;
  source: ts.Expression;
  callback: ts.Expression;
  status: FanoutStatus;
}

/** All Promise combinators over an I/O-making map in the file (cached per analysis). */
export function fanoutSites(ctx: RuleContext): FanoutSite[] {
  return ctx.memo('fanoutSites', () => {
    const out: FanoutSite[] = [];
    walk(ctx.sf, (n) => {
      if (!ts.isCallExpression(n)) return;
      const callee = strip(n.expression);
      // items.forEach(async (i) => ...): every item starts at once, and nobody awaits them.
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'forEach' && n.arguments[0]) {
        const callback = n.arguments[0];
        if (!callbackDoesIo(ctx, callback)) return;
        const status: FanoutStatus = isChunked(ctx, callee.expression, n) ? 'chunked' : isLimited(ctx, callback) ? 'limited' : 'unbounded';
        out.push({ kind: 'forEach', call: n, mapCall: n, source: callee.expression, callback, status });
        return;
      }
      const name = dottedName(n.expression);
      if (!name || !COMBINATORS.has(name) || !n.arguments[0]) return;
      const mapped = mappedArray(ctx, n.arguments[0]) ?? pushedInLoop(ctx, n.arguments[0]);
      if (!mapped || !callbackDoesIo(ctx, mapped.callback)) return;
      const status: FanoutStatus = isChunked(ctx, mapped.source, n)
        ? 'chunked'
        : isLimited(ctx, mapped.callback)
          ? 'limited'
          : 'unbounded';
      out.push({ call: n, ...mapped, status });
    });
    return out;
  });
}

interface Mapped {
  kind: FanoutKind;
  mapCall: ts.CallExpression;
  source: ts.Expression;
  callback: ts.Expression;
}

/**
 * const ps: Promise<X>[] = [];
 * for (const item of items) ps.push(io(item));
 * await Promise.all(ps);
 * The pushed expression plays the role of the map callback. Requires the push to sit in a loop.
 */
function pushedInLoop(ctx: RuleContext, arg: ts.Expression): Mapped | undefined {
  const id = strip(arg);
  if (!ts.isIdentifier(id)) return undefined;
  const decls = ctx.io.variables.get(id.text) ?? [];
  const init = decls.length === 1 && decls[0]!.initializer ? strip(decls[0]!.initializer) : undefined;
  if (!init || !ts.isArrayLiteralExpression(init) || init.elements.length > 0) return undefined;
  const scope: ts.Node = enclosingFunctions(decls[0]!)[0] ?? ctx.sf;
  let found: Mapped | undefined;
  walk(scope, (n) => {
    if (found) return false;
    if (!ts.isCallExpression(n) || !n.arguments[0]) return undefined;
    const callee = strip(n.expression);
    if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'push') return undefined;
    const recv = strip(callee.expression);
    if (!ts.isIdentifier(recv) || recv.text !== id.text || !ctx.io.containsIo(n.arguments[0])) return undefined;
    let loop: ts.Node | undefined;
    for (let p = n.parent; p && p !== scope && !isFunctionNode(p); p = p.parent) {
      if (isLoop(p)) {
        loop = p;
        break;
      }
    }
    if (!loop) return undefined;
    const source = ts.isForOfStatement(loop) || ts.isForInStatement(loop) ? loop.expression : recv;
    found = { kind: 'push', mapCall: n, source, callback: n.arguments[0] };
    return false;
  });
  return found;
}

function mappedArray(ctx: RuleContext, arg: ts.Expression): Mapped | undefined {
  let e = strip(arg);
  // const promises = items.map(...); await Promise.all(promises);
  if (ts.isIdentifier(e)) {
    const decls = ctx.io.variables.get(e.text) ?? [];
    if (decls.length !== 1 || !decls[0]!.initializer) return undefined;
    e = strip(decls[0]!.initializer);
  }
  if (!ts.isCallExpression(e)) return undefined;
  const callee = strip(e.expression);
  if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'map' && e.arguments[0]) {
    return { kind: 'combinator', mapCall: e, source: callee.expression, callback: e.arguments[0] };
  }
  if (dottedName(callee) === 'Array.from' && e.arguments[0] && e.arguments[1]) {
    return { kind: 'combinator', mapCall: e, source: e.arguments[0], callback: e.arguments[1] };
  }
  return undefined;
}

function callbackDoesIo(ctx: RuleContext, callback: ts.Expression): boolean {
  const cb = strip(callback);
  if (ts.isIdentifier(cb)) return ctx.io.ioFunctionNames.has(cb.text);
  return ctx.io.containsIo(cb);
}

export function isLimiterCall(call: ts.CallExpression): boolean {
  const callee = strip(call.expression);
  if (ts.isIdentifier(callee)) return LIMITER_NAME.test(callee.text);
  if (ts.isPropertyAccessExpression(callee)) {
    if (LIMITER_NAME.test(callee.name.text)) return true;
    return LIMITER_METHODS.has(callee.name.text) && LIMITER_NAME.test(dottedName(callee.expression) ?? '');
  }
  // pLimit(5)(() => fetch(x))
  if (ts.isCallExpression(callee)) return isLimiterCall(callee);
  return false;
}

/** Is `node` an argument (at any depth) of a limiter call, before reaching `stop`? */
function wrappedInLimiter(node: ts.Node, stop: ts.Node): boolean {
  let child: ts.Node = node;
  for (let p = node.parent; p && p !== stop; child = p, p = p.parent) {
    if (ts.isCallExpression(p) && p.expression !== child && isLimiterCall(p)) return true;
  }
  return false;
}

function isLimited(ctx: RuleContext, callback: ts.Expression): boolean {
  const cb = strip(callback);
  // items.map(limiter.wrap(fetchOne))
  if (ts.isCallExpression(cb)) return isLimiterCall(cb);
  if (!isFunctionNode(cb)) return false;
  // Every I/O site inside the callback must go through a limiter.
  const sites: ts.Node[] = ctx.io.ioishCalls(cb);
  walk(cb, (n) => {
    if (ts.isIdentifier(n) && ctx.io.ioFunctionNames.has(n.text) && ts.isCallExpression(n.parent) && n.parent.arguments.includes(n)) {
      sites.push(n); // limit(fetchOne, id)
    }
  });
  return sites.length > 0 && sites.every((s) => wrappedInLimiter(s, cb));
}

function isChunkCall(e: ts.Expression): boolean {
  const s = strip(e);
  return ts.isCallExpression(s) && CHUNK_NAME.test(calleeName(s) ?? '');
}

function declaresName(init: ts.ForInitializer, name: string): boolean {
  if (!ts.isVariableDeclarationList(init)) return false;
  return init.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name);
}

function isChunked(ctx: RuleContext, source: ts.Expression, at: ts.Node): boolean {
  if (isChunkCall(source)) return true;
  const s = strip(source);
  if (!ts.isIdentifier(s)) return false;
  // for (const batch of chunk(items, 10)) { await Promise.all(batch.map(...)); }
  // Only looks at loops in the same function: a callback boundary usually means parallel again.
  for (let p = at.parent; p && !isFunctionNode(p); p = p.parent) {
    if (ts.isForOfStatement(p) && declaresName(p.initializer, s.text)) {
      if (isChunkCall(p.expression)) return true;
      const it = strip(p.expression);
      if (ts.isIdentifier(it)) {
        const decls = ctx.io.variables.get(it.text) ?? [];
        return decls.length === 1 && decls[0]!.initializer !== undefined && isChunkCall(decls[0]!.initializer);
      }
      return false;
    }
  }
  return false;
}

/** Names called (or passed as callbacks) inside a fan-out callback: the entry points it reaches. */
export function namesCalledIn(ctx: RuleContext, callback: ts.Expression): Set<string> {
  const names = new Set<string>();
  const cb = strip(callback);
  if (ts.isIdentifier(cb)) {
    names.add(cb.text);
    return names;
  }
  walk(cb, (n) => {
    if (!ts.isCallExpression(n)) return;
    const name = ctx.io.calledName(n);
    if (name) names.add(name);
    for (const a of n.arguments) {
      const s = strip(a);
      if (ts.isIdentifier(s)) names.add(s.text);
    }
  });
  return names;
}

export const unboundedFanout: Rule = (ctx) => {
  const R = ctx.config.downstream.rateLimitRps;
  return fanoutSites(ctx).map((site) => {
    const range = rangeOf(ctx.sf, site.call.expression);
    if (site.status === 'limited') {
      return ctx.finding({
        ruleId: 'unbounded-fanout',
        range,
        title: 'Concurrency-limited fan-out',
        explanation: 'Requests go through a concurrency limiter, so the number in flight stays bounded however many messages arrive.',
        evaluate: fixed('great', 'in-flight requests capped by the limiter'),
      });
    }
    if (site.status === 'chunked') {
      return ctx.finding({
        ruleId: 'unbounded-fanout',
        range,
        title: 'Chunked fan-out',
        explanation: 'The array is split into chunks first, so only one chunk of requests is in flight at a time.',
        evaluate: fixed('great', 'in-flight requests capped by the chunk size'),
      });
    }
    if (site.kind === 'forEach') {
      return ctx.finding({
        ruleId: 'unbounded-fanout',
        range,
        title: 'Fire-and-forget fan-out',
        explanation:
          `forEach doesn't wait for async callbacks: every item fires a request at once (~${formatNumber(R)}/s allowed downstream), ` +
          `nothing awaits them, so the Lambda can return or freeze mid-request and errors are lost. ` +
          'Use `for...of` with `await`, or `Promise.all` with a concurrency limiter.',
        evaluate: (L) => {
          const ratio = L / R;
          return { heat: heatFromRatio(ratio), ratio, note: `~${formatNumber(L)} unawaited concurrent requests vs ~${formatNumber(R)} rps limit` };
        },
      });
    }
    return ctx.finding({
      ruleId: 'unbounded-fanout',
      range,
      title: 'Unbounded fan-out',
      explanation:
        `Every item fires a request at the same time. At 10 items that's fine; at 1,000 it's 1,000 simultaneous ` +
        `requests into a downstream that allows ~${formatNumber(R)}/s, which causes 429s and retries.`,
      evaluate: (L) => {
        const ratio = L / R;
        return { heat: heatFromRatio(ratio), ratio, note: `~${formatNumber(L)} concurrent requests vs ~${formatNumber(R)} rps limit` };
      },
    });
  });
};
