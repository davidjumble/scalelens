import { describe, expect, it } from 'vitest';
import { analyseFixture } from './helpers';

describe('bad-handler.ts (shipment-tracking handler)', () => {
  const a = analyseFixture('bad-handler.ts', 1000);

  it('unbounded-fanout on the Promise.allSettled line, veryBad at 1,000 msgs', () => {
    const fs = a.at('unbounded-fanout', 'await Promise.allSettled(');
    expect(fs).toHaveLength(1);
    expect(fs[0]!.heat).toBe('veryBad');
  });

  it('http-no-timeout on the axios.get line', () => {
    const fs = a.at('http-no-timeout', 'await axios.get(');
    expect(fs).toHaveLength(1);
    // lookupStatus is called from the unbounded fan-out, so a hang is multiplied.
    expect(fs[0]!.heat).toBe('veryBad');
  });

  it('sqs-no-partial-batch on the handler signature', () => {
    const fs = a.at('sqs-no-partial-batch', 'export const handler');
    expect(fs).toHaveLength(1);
    expect(fs[0]!.heat).toBe('veryBad');
    expect(a.textOf(fs[0]!.range)).toBe('export const handler = async (event: SQSEvent): Promise<string[]> =>');
  });
});
