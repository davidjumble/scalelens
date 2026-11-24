import { describe, expect, it } from 'vitest';
import * as ts from 'typescript';
import { parseSource } from '../../src/core/ast';
import { buildIoGraph, type IoGraph } from '../../src/core/ioGraph';

function graph(src: string, fileName = 'x.ts'): IoGraph {
  return buildIoGraph(parseSource(src, fileName));
}

/** Text of every detected network I/O call's callee. */
function ioCallees(g: IoGraph): string[] {
  return g.ioCalls.map((c) => c.call.expression.getText(g.sourceFile));
}

function fn(g: IoGraph, name: string) {
  const f = g.functions.find((x) => x.name === name);
  if (!f) throw new Error(`no function ${name}`);
  return f;
}

describe('ioGraph: direct network I/O', () => {
  it('detects fetch, including globalThis.fetch', () => {
    const g = graph(`fetch('/a'); globalThis.fetch('/b'); window.fetch('/c');`);
    expect(ioCallees(g)).toEqual(['fetch', 'globalThis.fetch', 'window.fetch']);
  });

  it('detects axios and its HTTP methods', () => {
    const g = graph(`
      import axios from 'axios';
      axios({ url: '/a' });
      axios.get('/a'); axios.post('/a', {}); axios.put('/a', {}); axios.patch('/a', {});
      axios.delete('/a'); axios.request({ url: '/a' });
      axios.isAxiosError(e); axios.create();
    `);
    expect(ioCallees(g)).toEqual([
      'axios',
      'axios.get',
      'axios.post',
      'axios.put',
      'axios.patch',
      'axios.delete',
      'axios.request',
    ]);
  });

  it('follows aliased imports and require()', () => {
    const g = graph(`
      import http from 'axios';
      import * as ax from 'axios';
      const req = require('axios');
      const req2 = require('axios').default;
      http.get('/1'); ax.post('/2', {}); req('/3'); req2.get('/4');
    `);
    expect(ioCallees(g)).toEqual(['http.get', 'ax.post', 'req', 'req2.get']);
  });

  it('detects calls on axios.create() instances, and their timeout', () => {
    const g = graph(`
      import axios from 'axios';
      const withTimeout = axios.create({ baseURL: 'x', timeout: 5000 });
      const without = axios.create({ baseURL: 'x' });
      const spread = axios.create({ ...base });
      const later = axios.create();
      later.defaults.timeout = 1000;
      const viaVar = axios.create(cfg);
      const cfg2 = { timeout: 1 };
      const resolved = axios.create(cfg2);
      withTimeout.get('/a'); without('/b'); spread.post('/c', {});
    `);
    expect(ioCallees(g)).toEqual(['withTimeout.get', 'without', 'spread.post']);
    expect(g.instances.get('withTimeout')?.timeout).toBe('yes');
    expect(g.instances.get('without')?.timeout).toBe('no');
    expect(g.instances.get('spread')?.timeout).toBe('unknown');
    expect(g.instances.get('later')?.timeout).toBe('yes');
    expect(g.instances.get('viaVar')?.timeout).toBe('unknown');
    expect(g.instances.get('resolved')?.timeout).toBe('yes');
  });

  it('notices axios.defaults.timeout', () => {
    expect(graph(`import axios from 'axios'; axios.defaults.timeout = 2000;`).globalAxiosTimeout).toBe(true);
    expect(graph(`import axios from 'axios';`).globalAxiosTimeout).toBe(false);
  });

  it('detects got, its methods and got.extend() instances', () => {
    const g = graph(`
      import got from 'got';
      const client = got.extend({ timeout: { request: 1000 } });
      got('/a'); got.post('/b', { json: {} }); client.get('/c'); got.paginate('/d');
    `);
    expect(ioCallees(g)).toEqual(['got', 'got.post', 'client.get']);
    expect(g.instances.get('client')?.timeout).toBe('yes');
  });

  it('ignores look-alike methods on other objects', () => {
    const g = graph(`
      const cache = new Map();
      cache.get('k'); client.get('/x'); api.post('/y'); repo.delete(1); myFetch('/z');
    `);
    expect(g.ioCalls).toHaveLength(0);
  });

  it('extracts the options argument by method shape', () => {
    const g = graph(`
      import axios from 'axios';
      axios.get('/a', { timeout: 1 });
      axios.post('/a', { body: 1 }, { timeout: 2 });
      axios.request({ timeout: 3 });
      axios('/only-url');
      axios({ url: '/a', timeout: 4 });
      axios('/a', { timeout: 5 });
      fetch('/a', { signal });
      fetch('/a');
    `);
    const opts = g.ioCalls.map((c) => c.options?.getText(g.sourceFile));
    expect(opts).toEqual([
      '{ timeout: 1 }',
      '{ timeout: 2 }',
      '{ timeout: 3 }',
      undefined,
      "{ url: '/a', timeout: 4 }",
      '{ timeout: 5 }',
      '{ signal }',
      undefined,
    ]);
  });

  it('resolves options passed as a same-file object variable', () => {
    const g = graph(`
      import axios from 'axios';
      const opts = { timeout: 1000 };
      axios.get('/a', opts);
      axios.get('/b', unknownOpts);
    `);
    expect(g.optionHas(g.ioCalls[0]!.options, 'timeout')).toBe('yes');
    expect(g.optionHas(g.ioCalls[1]!.options, 'timeout')).toBe('unknown');
    expect(g.optionHas(undefined, 'timeout')).toBe('no');
  });
});

describe('ioGraph: I/O functions', () => {
  it('tracks the three function forms', () => {
    const g = graph(`
      function decl() { return fetch('/a'); }
      const arrow = async () => fetch('/b');
      const expr = async function () { return fetch('/c'); };
      const pure = (x: number) => x * 2;
    `);
    expect(g.functions.map((f) => f.name)).toEqual(['decl', 'arrow', 'expr', 'pure']);
    expect([...g.ioFunctionNames].sort()).toEqual(['arrow', 'decl', 'expr']);
    expect(fn(g, 'pure').isIo).toBe(false);
  });

  it('propagates transitively through named calls (fixed point)', () => {
    // Declared in reverse order so a single pass would not be enough.
    const g = graph(`
      const top = () => middle();
      const middle = async () => { await bottom(); };
      async function bottom() { return axios.get('/x'); }
      const unrelated = () => 1;
    `);
    expect(fn(g, 'bottom').directIo).toBe(true);
    expect(fn(g, 'middle').directIo).toBe(false);
    expect(fn(g, 'middle').isIo).toBe(true);
    expect(fn(g, 'top').isIo).toBe(true);
    expect(fn(g, 'unrelated').isIo).toBe(false);
  });

  it('counts I/O functions passed as callbacks', () => {
    const g = graph(`
      const fetchOne = (id: string) => fetch('/' + id);
      export const all = (ids: string[]) => Promise.all(ids.map(fetchOne));
    `);
    expect(fn(g, 'all').isIo).toBe(true);
  });

  it('counts I/O inside anonymous callbacks, but not inside uncalled nested named functions', () => {
    const g = graph(`
      const viaCallback = (ids: string[]) => ids.map((id) => fetch(id));
      function outer() {
        const inner = () => fetch('/x');
        return 1;
      }
    `);
    expect(fn(g, 'viaCallback').isIo).toBe(true);
    expect(fn(g, 'inner').isIo).toBe(true);
    expect(fn(g, 'outer').isIo).toBe(false);
  });

  it('records exports in all supported forms', () => {
    const g = graph(`
      export const a = () => 1;
      export function b() {}
      const c = () => 1;
      function d() {}
      const e = () => 1;
      export { c, d as dee };
    `);
    expect(g.functions.filter((f) => f.exported).map((f) => f.name)).toEqual(['a', 'b', 'c', 'd']);
    expect(fn(g, 'e').exported).toBe(false);
  });

  it('records default and CommonJS exports', () => {
    const g = graph(
      `
      exports.handler = async (event) => fetch(event.url);
      module.exports.other = function () {};
      `,
      'x.js',
    );
    expect(g.functions.map((f) => [f.name, f.exported, f.isIo])).toEqual([
      ['handler', true, true],
      ['other', true, false],
    ]);
    const d = graph(`export default async (e: unknown) => 1;`);
    expect(d.functions.map((f) => [f.name, f.exported])).toEqual([['default', true]]);
  });

  it('answers containsIo / reachableFrom / namedFunctionOf', () => {
    const g = graph(`
      const io = () => fetch('/x');
      const a = () => b();
      const b = () => io();
      const c = () => 1;
    `);
    const sf = g.sourceFile;
    expect(g.containsIo(fn(g, 'a').node)).toBe(true); // calls b, which is an I/O function
    expect(g.containsIo(fn(g, 'c').node)).toBe(false);
    expect([...g.reachableFrom(['a'])].sort()).toEqual(['a', 'b', 'fetch', 'io']);

    let ioCall: ts.Node | undefined;
    sf.forEachChild(function visit(n): void {
      if (ts.isCallExpression(n) && n.expression.getText(sf) === 'fetch') ioCall = n;
      n.forEachChild(visit);
    });
    expect(g.namedFunctionOf(ioCall!)?.name).toBe('io');
  });
});
