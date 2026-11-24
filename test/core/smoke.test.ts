import { describe, expect, it } from 'vitest';
import * as ts from 'typescript';

describe('toolchain', () => {
  it('can parse TypeScript with the compiler API', () => {
    const sf = ts.createSourceFile('x.ts', 'const a = 1;', ts.ScriptTarget.Latest, true);
    expect(sf.statements).toHaveLength(1);
  });
});
