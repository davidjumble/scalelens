import { describe, expect, it } from 'vitest';
import { analyseFixture, analyseText, heats } from '../helpers';

describe('sqs-no-partial-batch: bad fixture', () => {
  const a = analyseFixture('rules/sqs-no-partial-batch.bad.ts');
  const fs = a.rule('sqs-no-partial-batch');

  it('flags handlers that never return batchItemFailures, or rethrow per message', () => {
    expect(fs.map((f) => [f.range.startLine, f.message.split(':')[0]])).toEqual([
      [a.line('export const handler'), "SQS handler doesn't return batchItemFailures"],
      [a.line('export async function rethrowing'), "SQS handler throws on one message's failure"],
      [a.line('export const typedHandler'), "SQS handler doesn't return batchItemFailures"],
    ]);
  });

  it('ranges over the signature only', () => {
    expect(a.textOf(fs[0]!.range)).toBe('export const handler = async (event: SQSEvent): Promise<void> =>');
    expect(a.textOf(fs[1]!.range)).toBe('export async function rethrowing(event: SQSEvent)');
  });

  it('scores the blast radius by load', () => {
    const at = (load: number) => heats(analyseFixture('rules/sqs-no-partial-batch.bad.ts', load).rule('sqs-no-partial-batch'))[0];
    expect(at(1)).toBe('good');
    expect(at(10)).toBe('worse');
    expect(at(100)).toBe('reallyWorse');
    expect(at(101)).toBe('veryBad');
    expect(fs[0]!.ladder.map((s) => s.heat)).toEqual(['worse', 'reallyWorse', 'veryBad', 'veryBad']);
    expect(fs[0]!.message).toContain('one failure retries all 100 messages');
    expect(fs[0]!.ratio).toBeUndefined();
  });
});

describe('sqs-no-partial-batch: good fixture', () => {
  const a = analyseFixture('rules/sqs-no-partial-batch.good.ts', 10000);

  it('marks handlers reporting batchItemFailures (or using Powertools) great', () => {
    expect(a.rule('sqs-no-partial-batch').map((f) => [f.range.startLine, f.heat])).toEqual([
      [a.line('export const handler'), 'great'],
      [a.line('export async function annotated'), 'great'],
      [a.line('export const powertools'), 'great'],
    ]);
  });

  it('ignores non-exported functions', () => {
    expect(a.at('sqs-no-partial-batch', 'const internal')).toEqual([]);
  });
});

describe('sqs-no-partial-batch: edge cases', () => {
  it('follows a same-file response builder and export { } lists', () => {
    const a = analyseText(`
      const respond = (ids: string[]) => ({ batchItemFailures: ids.map((itemIdentifier) => ({ itemIdentifier })) });
      const main = async (event: SQSEvent) => {
        const failed: string[] = [];
        return respond(failed);
      };
      export { main };
    `);
    expect(heats(a.rule('sqs-no-partial-batch'))).toEqual(['great']);
  });

  it('does not count throws caught inside the loop, or rejected promises under allSettled', () => {
    const a = analyseText(`
      export async function handler(event: SQSEvent) {
        const batchItemFailures = [];
        for (const r of event.Records) {
          try { if (!r.body) throw new Error('x'); } catch { batchItemFailures.push({ itemIdentifier: r.messageId }); }
        }
        await Promise.allSettled(event.Records.map(async (r) => { if (!r.body) throw new Error('y'); }));
        return { batchItemFailures };
      }
    `);
    expect(heats(a.rule('sqs-no-partial-batch'))).toEqual(['great']);
  });

  it('recognises JSDoc-typed JavaScript handlers', () => {
    const a = analyseText(
      `
      /** @param {import('aws-lambda').SQSEvent} event */
      exports.handler = async (event) => { for (const r of event.Records) await work(r); };
      `,
      'handler.js',
    );
    expect(heats(a.rule('sqs-no-partial-batch'))).toEqual(['reallyWorse']);
  });
});
