import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, mergeConfig, parseConfigText, validateConfig } from '../../src/core/config';

describe('config defaults', () => {
  it('matches the documented defaults', () => {
    expect(DEFAULT_CONFIG).toEqual({
      loadLevels: [10, 100, 1000, 10000],
      defaultLoad: 100,
      downstream: { rateLimitRps: 100, p99LatencyMs: 300 },
      lambda: { timeoutMs: 30000 },
      defaultHttpTimeoutMs: 5000,
    });
  });

  it('mergeConfig() with no layers returns a copy of the defaults', () => {
    const c = mergeConfig();
    expect(c).toEqual(DEFAULT_CONFIG);
    c.downstream.rateLimitRps = 1;
    expect(DEFAULT_CONFIG.downstream.rateLimitRps).toBe(100);
  });
});

describe('validateConfig', () => {
  it('accepts an empty object and a full valid object', () => {
    expect(validateConfig({})).toEqual({ ok: true, value: {} });
    const full = {
      $schema: 'x',
      loadLevels: [5, 50],
      defaultLoad: 5,
      downstream: { rateLimitRps: 20, p99LatencyMs: 800 },
      lambda: { timeoutMs: 900000 },
      defaultHttpTimeoutMs: 2000,
    };
    const r = validateConfig(full);
    expect(r.ok).toBe(true);
  });

  it.each([
    [[], 'must be a JSON object'],
    [null, 'must be a JSON object'],
    [{ loadLevels: [] }, 'loadLevels'],
    [{ loadLevels: [10, -1] }, 'loadLevels'],
    [{ loadLevels: 'many' }, 'loadLevels'],
    [{ defaultLoad: 0 }, 'defaultLoad'],
    [{ downstream: { rateLimitRps: '100' } }, 'downstream.rateLimitRps'],
    [{ downstream: { rps: 1 } }, 'downstream.rps'],
    [{ downstream: 3 }, 'downstream'],
    [{ lambda: { timeoutMs: Infinity } }, 'lambda.timeoutMs'],
    [{ defaultHttpTimeoutMs: -5 }, 'defaultHttpTimeoutMs'],
    [{ downStream: {} }, 'Unknown field "downStream"'],
  ])('rejects %j', (raw, fragment) => {
    const r = validateConfig(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join('\n')).toContain(fragment);
  });
});

describe('parseConfigText', () => {
  it('reports invalid JSON', () => {
    const r = parseConfigText('{ "loadLevels": [10, }');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toMatch(/Invalid JSON/);
  });

  it('parses valid JSON', () => {
    expect(parseConfigText('{"defaultLoad": 1000}')).toEqual({ ok: true, value: { defaultLoad: 1000 } });
  });
});

describe('mergeConfig', () => {
  it('applies layers in order, later wins, nested fields merge', () => {
    const c = mergeConfig({ downstream: { rateLimitRps: 50 }, defaultLoad: 10 }, { downstream: { p99LatencyMs: 1000 }, defaultLoad: 1000 });
    expect(c.downstream).toEqual({ rateLimitRps: 50, p99LatencyMs: 1000 });
    expect(c.defaultLoad).toBe(1000);
    expect(c.lambda.timeoutMs).toBe(30000);
  });

  it('sorts and de-duplicates load levels', () => {
    expect(mergeConfig({ loadLevels: [1000, 10, 10, 100] }).loadLevels).toEqual([10, 100, 1000]);
  });
});
