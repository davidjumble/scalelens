import { describe, expect, it } from 'vitest';
import { formatFindingMarkdown } from '../../src/core/format';
import { analyseFixture } from './helpers';

describe('formatFindingMarkdown', () => {
  it('renders level, rule, message, explanation and the load ladder', () => {
    const f = analyseFixture('bad-handler.ts', 1000).rule('unbounded-fanout')[0]!;
    const md = formatFindingMarkdown(f, 1000);
    expect(md.split('\n')[0]).toBe('🔴 **Very bad at 1,000 msgs** — `unbounded-fanout`  ');
    expect(md).toContain('~1,000 concurrent requests vs ~100 rps limit');
    expect(md).toContain('**Why:** Every item fires a request at the same time.');
    expect(md.endsWith('10 → 🔵 · 100 → 🟠 · 1,000 → 🔴 · 10,000 → 🔴')).toBe(true);
  });
});
