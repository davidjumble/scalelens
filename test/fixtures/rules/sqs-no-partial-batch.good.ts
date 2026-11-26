import type { SQSBatchItemFailure, SQSBatchResponse, SQSEvent } from 'aws-lambda';
import { BatchProcessor, EventType, processPartialResponse } from '@aws-lambda-powertools/batch';

async function processRecord(body: string): Promise<void> {
  JSON.parse(body);
}

export const handler = async (event: SQSEvent) => {
  const batchItemFailures: SQSBatchItemFailure[] = [];
  for (const record of event.Records) {
    try {
      await processRecord(record.body);
    } catch {
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures };
};

export async function annotated(event: SQSEvent): Promise<SQSBatchResponse> {
  const response: SQSBatchResponse = { batchItemFailures: [] };
  return response;
}

const processor = new BatchProcessor(EventType.SQS);
export const powertools = async (event: SQSEvent, context: unknown) =>
  processPartialResponse(event, (r: { body: string }) => processRecord(r.body), processor, { context });

// Not exported: not a Lambda entry point, so no finding.
const internal = async (event: SQSEvent) => {
  await processRecord(event.Records[0]!.body);
};
