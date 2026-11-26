import type { SQSEvent, SQSHandler } from 'aws-lambda';

async function processRecord(body: string): Promise<void> {
  JSON.parse(body);
}

// Returns nothing: any thrown error retries the whole batch.
export const handler = async (event: SQSEvent): Promise<void> => {
  for (const record of event.Records) {
    await processRecord(record.body);
  }
};

// Reports failures, but rethrows on the first bad record anyway.
export async function rethrowing(event: SQSEvent) {
  const batchItemFailures: { itemIdentifier: string }[] = [];
  for (const record of event.Records) {
    try {
      await processRecord(record.body);
    } catch (err) {
      throw err;
    }
  }
  return { batchItemFailures };
}

// Typed via SQSHandler instead of the parameter.
export const typedHandler: SQSHandler = async (event) => {
  event.Records.forEach((r) => {
    if (!r.body) throw new Error('empty body');
  });
};
