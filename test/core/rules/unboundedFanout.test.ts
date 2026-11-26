import { describe, expect, it } from 'vitest';
import { analyseFixture, analyseText, heats } from '../helpers';

describe('unbounded-fanout: bad fixture', () => {
  const a = analyseFixture('rules/unbounded-fanout.bad.ts');

  it('flags Promise.all over .map, via a variable, and over Array.from', () => {
    expect(a.rule('unbounded-fanout').map((f) => f.range.startLine)).toEqual([
      a.line('await Promise.all(userIds.map'),
      a.line('await Promise.allSettled(sends)'),
      a.line('Promise.all(Array.from'),
    ]);
  });

  it('squiggles the combinator itself', () => {
    expect(a.rule('unbounded-fanout').map((f) => a.textOf(f.range))).toEqual(['Promise.all', 'Promise.allSettled', 'Promise.all']);
  });

  it('scores ratio = load / rateLimitRps', () => {
    const f = a.rule('unbounded-fanout')[0]!;
    expect(f.ratio).toBe(1);
    expect(f.heat).toBe('reallyWorse');
    expect(f.message).toBe('Unbounded fan-out: ~100 concurrent requests vs ~100 rps limit.');
    expect(f.ladder).toEqual([
      { load: 10, heat: 'great', note: '~10 concurrent requests vs ~100 rps limit' },
      { load: 100, heat: 'reallyWorse', note: '~100 concurrent requests vs ~100 rps limit' },
      { load: 1000, heat: 'veryBad', note: '~1,000 concurrent requests vs ~100 rps limit' },
      { load: 10000, heat: 'veryBad', note: '~10,000 concurrent requests vs ~100 rps limit' },
    ]);
    expect(f.explanation).toContain('allows ~100/s');
  });

  it('heats up as load grows', () => {
    expect(heats(analyseFixture('rules/unbounded-fanout.bad.ts', 10).rule('unbounded-fanout'))).toEqual(['great', 'great', 'great']);
    expect(heats(analyseFixture('rules/unbounded-fanout.bad.ts', 40).rule('unbounded-fanout'))).toEqual(['good', 'good', 'good']);
    expect(heats(analyseFixture('rules/unbounded-fanout.bad.ts', 1000).rule('unbounded-fanout'))).toEqual(['veryBad', 'veryBad', 'veryBad']);
  });

  it('uses the configured downstream rate limit', () => {
    const relaxed = analyseFixture('rules/unbounded-fanout.bad.ts', 100, { downstream: { rateLimitRps: 1000 } });
    expect(heats(relaxed.rule('unbounded-fanout'))).toEqual(['great', 'great', 'great']);
  });
});

describe('unbounded-fanout: good fixture', () => {
  const a = analyseFixture('rules/unbounded-fanout.good.ts', 10000);

  it('marks limited and chunked fan-out as great, even at 10,000 msgs', () => {
    const fs = a.rule('unbounded-fanout');
    expect(fs.map((f) => [f.range.startLine, f.heat, f.message])).toEqual([
      [a.line('limit(() => notify'), 'great', 'Concurrency-limited fan-out: in-flight requests capped by the limiter.'],
      [a.line('queue.add(() => notify'), 'great', 'Concurrency-limited fan-out: in-flight requests capped by the limiter.'],
      [a.line('batch.map((id) => notify'), 'great', 'Chunked fan-out: in-flight requests capped by the chunk size.'],
    ]);
  });

  it('ignores Promise.all over work that does no network I/O', () => {
    expect(a.at('unbounded-fanout', 'JSON.parse(b)')).toEqual([]);
  });
});

describe('unbounded-fanout: edge cases', () => {
  it('treats chunk(...).map(...) and pLimit(n)(...) as bounded', () => {
    const a = analyseText(`
      const get = (id: string) => fetch('/x/' + id, { signal });
      Promise.all(chunk(ids, 5).map((c) => get(c)));
      Promise.all(ids.map((id) => pLimit(5)(() => get(id))));
    `);
    expect(heats(a.rule('unbounded-fanout'))).toEqual(['great', 'great']);
  });

  it('is unbounded when only some of the I/O goes through the limiter', () => {
    const a = analyseText(`
      const get = (id: string) => fetch('/x/' + id, { signal });
      Promise.all(ids.map(async (id) => { await limit(() => get(id)); await get(id + 'b'); }));
    `);
    expect(heats(a.rule('unbounded-fanout'))).toEqual(['reallyWorse']);
  });

  it('flags any / race too, and passes a bare I/O function reference', () => {
    const a = analyseText(`
      const get = (id: string) => fetch('/x/' + id);
      Promise.any(ids.map(get));
      Promise.race(ids.map(get));
    `);
    expect(a.rule('unbounded-fanout')).toHaveLength(2);
  });
});
