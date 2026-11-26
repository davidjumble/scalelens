import { describe, expect, it } from 'vitest';
import { analyseFixture } from './helpers';

// Same kinds of problems as bad-handler.ts, written differently: a client class with its own
// axios instance, fetch instead of axios, a push-in-a-loop fan-out and a forEach fire-and-forget.
describe('order-sync-handler.ts', () => {
  const a = analyseFixture('order-sync-handler.ts', 1000);

  it('http-no-timeout on the class instance call, escalated through the class method', () => {
    const [f] = a.at('http-no-timeout', 'await this.http.post(');
    expect(f?.heat).toBe('veryBad');
    expect(a.textOf(f!.range)).toBe('this.http.post');
    expect(f!.message).toContain('in InventoryClient.reserve(), which an unbounded fan-out calls');
  });

  it('http-no-timeout on fetch without a signal', () => {
    expect(a.at('http-no-timeout', 'await fetch(').map((f) => f.heat)).toEqual(['veryBad']);
  });

  it('got call with a timeout is great', () => {
    expect(a.at('http-no-timeout', 'await got.post(').map((f) => f.heat)).toEqual(['great']);
  });

  it('unbounded-fanout on the push-in-a-loop Promise.all', () => {
    expect(a.at('unbounded-fanout', 'await Promise.all(reservations)').map((f) => f.heat)).toEqual(['veryBad']);
  });

  it('unbounded-fanout on the nested per-item map and on orders.map(priceOrder)', () => {
    expect(a.at('unbounded-fanout', 'order.items.map((item) => getPrice')).toHaveLength(1);
    expect(a.at('unbounded-fanout', 'orders.map(priceOrder)')).toHaveLength(1);
  });

  it('unbounded-fanout on forEach(async ...) as fire-and-forget', () => {
    const [f] = a.at('unbounded-fanout', 'orders.forEach(async');
    expect(f?.message).toMatch(/^Fire-and-forget fan-out/);
    expect(a.textOf(f!.range)).toBe('orders.forEach');
  });

  it('sqs-no-partial-batch on the SQSHandler-typed handler', () => {
    expect(a.at('sqs-no-partial-batch', 'export const handler').map((f) => f.heat)).toEqual(['veryBad']);
  });

  it('nothing else', () => {
    expect(a.findings).toHaveLength(8);
  });
});
