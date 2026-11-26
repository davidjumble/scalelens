// Original fixture: an SQS handler that looks up shipment status with a carrier API.
// It intentionally contains the patterns Scalelens should flag, and doesn't type-check.
import { SQSEvent, SQSRecord } from 'aws-lambda';
import axios from 'axios';

const CARRIER_API_URL = process.env.CARRIER_API_URL ?? 'https://carrier.example.com/v1/shipments/';

interface TrackingRequest { trackingNumber: string }

type Parsed =
    | { ok: true; request: TrackingRequest }
    | { ok: false; reason: 'bad-json' | 'missing-tracking-number' };

const parseMessage = (record: SQSRecord): Parsed => {
    let body: unknown;
    try {
        body = JSON.parse(record.body);
    } catch {
        console.warn(`Message ${record.messageId} is not JSON`);
        return { ok: false, reason: 'bad-json' };
    }
    const trackingNumber = (body as { trackingNumber?: unknown }).trackingNumber;
    if (typeof trackingNumber !== 'string') {
        return { ok: false, reason: 'missing-tracking-number' };
    }
    return { ok: true, request: { trackingNumber } };
};

const lookupStatus = async (trackingNumber: string): Promise<string> => {
    try {
        const res = await axios.get(`${CARRIER_API_URL}${trackingNumber}`);
        if (res.status >= 500 || res.status === 429) {
            return 'carrier unavailable';
        }
        if (res.status === 404) {
            return 'unknown shipment';
        }
        return res.data.status;
    } catch {
        return 'unknown';
    }
};

export const handler = async (event: SQSEvent): Promise<string[]> => {
    const parsed = event.Records.map(parseMessage);
    const requests = parsed.flatMap((p) => (p.ok ? [p.request] : []));
    if (requests.length === 0) {
        throw new Error('Nothing to look up');
    }
    const results = await Promise.allSettled(requests.map((r) => lookupStatus(r.trackingNumber)));
    return results.map((r) => (r.status === 'fulfilled' ? r.value : 'error'));
};
