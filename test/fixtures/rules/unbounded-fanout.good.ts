import axios from 'axios';
import pLimit from 'p-limit';
import PQueue from 'p-queue';
import { chunk } from 'lodash';

const limit = pLimit(10);
const queue = new PQueue({ concurrency: 10 });

const notify = async (userId: string) => {
  await axios.post('https://notify.example.com/send', { userId }, { timeout: 2000 });
};

export async function notifyAllLimited(userIds: string[]) {
  await Promise.all(userIds.map((id) => limit(() => notify(id))));
}

export async function notifyAllQueued(userIds: string[]) {
  await Promise.all(userIds.map((id) => queue.add(() => notify(id))));
}

export async function notifyAllChunked(userIds: string[]) {
  for (const batch of chunk(userIds, 10)) {
    await Promise.all(batch.map((id) => notify(id)));
  }
}

// Not I/O at all: no finding.
export async function parseAll(bodies: string[]) {
  return Promise.all(bodies.map(async (b) => JSON.parse(b)));
}
