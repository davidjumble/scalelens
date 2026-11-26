import { describe, expect, it } from 'vitest';
import { analyseFixture, analyseText, heats } from '../helpers';

describe('http-no-timeout: bad fixture', () => {
  const a = analyseFixture('rules/http-no-timeout.bad.ts');
  const fs = a.rule('http-no-timeout');

  it('flags every call without a timeout', () => {
    expect(fs.map((f) => [a.textOf(f.range), f.heat])).toEqual([
      ['axios.get', 'reallyWorse'],
      ['axios.post', 'reallyWorse'],
      ['api.get', 'reallyWorse'],
      ['axios.get', 'reallyWorse'], // timeout: 0 means "never"
      ['fetch', 'reallyWorse'],
      ['fetch', 'reallyWorse'],
      ['got', 'reallyWorse'],
      ['axios.get', 'veryBad'], // inside an unbounded fan-out
    ]);
  });

  it('is load-independent', () => {
    for (const f of fs) expect(new Set(f.ladder.map((s) => s.heat)).size).toBe(1);
    expect(heats(analyseFixture('rules/http-no-timeout.bad.ts', 10).rule('http-no-timeout'))).toEqual(heats(fs));
  });

  it('explains the Lambda-timeout worst case and how to fix it', () => {
    expect(fs[0]!.message).toBe('HTTP call without a timeout: no timeout: can hang until the Lambda times out (30 s).');
    expect(fs[0]!.explanation).toContain('set `timeout`');
    expect(a.at('http-no-timeout', 'return fetch(url, { method')[0]!.explanation).toContain('AbortSignal.timeout');
    expect(fs[7]!.message).toContain('inside an unbounded fan-out');
  });
});

describe('http-no-timeout: good fixture', () => {
  const a = analyseFixture('rules/http-no-timeout.good.ts');

  it('marks every call with a timeout great', () => {
    expect(a.rule('http-no-timeout').map((f) => [a.textOf(f.range), f.heat])).toEqual([
      ['axios.get', 'great'],
      ['axios.post', 'great'],
      ['api.get', 'great'],
      ['fetch', 'great'],
      ['got', 'great'],
    ]);
  });

  it('says nothing about options it cannot see', () => {
    expect(a.at('http-no-timeout', 'fetch(url, options)')).toEqual([]);
  });
});

describe('http-no-timeout: edge cases', () => {
  it('honours axios.defaults.timeout and instance.defaults.timeout', () => {
    const a = analyseText(`
      import axios from 'axios';
      axios.defaults.timeout = 1000;
      const api = axios.create();
      api.defaults.timeout = 1000;
      axios.get('/a'); api.get('/b');
    `);
    expect(heats(a.rule('http-no-timeout'))).toEqual(['great', 'great']);
  });

  it('escalates calls in functions reached transitively from an unbounded fan-out', () => {
    const a = analyseText(`
      import axios from 'axios';
      const inner = (id: string) => axios.get('/x/' + id);
      const outer = (id: string) => inner(id);
      const lonely = () => axios.get('/y');
      export const run = (ids: string[]) => Promise.all(ids.map((id) => outer(id)));
    `);
    expect(a.rule('http-no-timeout').map((f) => [f.range.startLine, f.heat])).toEqual([
      [a.line('const inner'), 'veryBad'],
      [a.line('const lonely'), 'reallyWorse'],
    ]);
    expect(a.rule('http-no-timeout')[0]!.message).toContain('in inner(), which an unbounded fan-out calls');
  });

  it('does not escalate when the fan-out is limited', () => {
    const a = analyseText(`
      import axios from 'axios';
      const get = (id: string) => axios.get('/x/' + id);
      Promise.all(ids.map((id) => limit(() => get(id))));
    `);
    expect(heats(a.rule('http-no-timeout'))).toEqual(['reallyWorse']);
  });
});
