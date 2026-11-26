import { describe, expect, it } from 'vitest';
import { analyseText, heats } from '../helpers';

describe('unbounded-fanout: hand-written patterns', () => {
  it('push in a loop, then Promise.all', () => {
    const a = analyseText(`
      const get = (id: string) => fetch('/x/' + id, { signal });
      export async function run(ids: string[]) {
        const ps = [];
        for (const id of ids) ps.push(get(id));
        await Promise.all(ps);
      }
    `);
    expect(heats(a.rule('unbounded-fanout'))).toEqual(['reallyWorse']);
  });

  it('push through a limiter, or over chunks, is great', () => {
    const a = analyseText(`
      const get = (id: string) => fetch('/x/' + id, { signal });
      export async function run(ids: string[]) {
        const ps = [];
        for (const id of ids) ps.push(limit(() => get(id)));
        await Promise.all(ps);
        const qs = [];
        for (const c of chunk(ids, 10)) qs.push(get(c[0]));
        await Promise.all(qs);
      }
    `);
    expect(heats(a.rule('unbounded-fanout'))).toEqual(['great', 'great']);
  });

  it('ignores pushes outside a loop and non-I/O pushes', () => {
    const a = analyseText(`
      const get = (id: string) => fetch('/x/' + id, { signal });
      export async function run(ids: string[]) {
        const two = [];
        two.push(get('a')); two.push(get('b'));
        await Promise.all(two);
        const parsed = [];
        for (const id of ids) parsed.push(Promise.resolve(JSON.parse(id)));
        await Promise.all(parsed);
      }
    `);
    expect(a.rule('unbounded-fanout')).toEqual([]);
  });

  it('forEach with I/O is fire-and-forget; forEach without I/O or via a queue is not flagged as bad', () => {
    const a = analyseText(`
      const get = (id: string) => fetch('/x/' + id, { signal });
      ids.forEach(async (id) => { await get(id); });
      ids.forEach(get);
      ids.forEach((id) => console.log(id));
      ids.forEach((id) => queue.add(() => get(id)));
    `);
    expect(a.rule('unbounded-fanout').map((f) => [f.message.split(':')[0], f.heat])).toEqual([
      ['Fire-and-forget fan-out', 'reallyWorse'],
      ['Fire-and-forget fan-out', 'reallyWorse'],
      ['Concurrency-limited fan-out', 'great'],
    ]);
  });
});

describe('class-based clients', () => {
  it('tracks methods, this.method(), new Class().method() and instances on this', () => {
    const a = analyseText(`
      import axios from 'axios';
      class Api {
        private http: AxiosInstance;
        constructor() { this.http = axios.create({ timeout: 1000 }); }
        get(id: string) { return this.http.get('/x/' + id); }
        getTwice = (id: string) => this.get(id);
      }
      class Slow {
        #http = axios.create();
        get(id: string) { return this.#http.get('/y/' + id); }
      }
      const api = new Api();
      const slow = new Slow();
      export const run = (ids: string[]) => Promise.all(ids.map((id) => api.getTwice(id)));
      export const runSlow = (ids: string[]) => Promise.all(ids.map((id) => slow.get(id)));
    `);
    expect(a.rule('http-no-timeout').map((f) => [a.textOf(f.range), f.heat])).toEqual([
      ['this.http.get', 'great'],
      ['this.#http.get', 'veryBad'],
    ]);
    expect(heats(a.rule('unbounded-fanout'))).toEqual(['reallyWorse', 'reallyWorse']);
  });
});
