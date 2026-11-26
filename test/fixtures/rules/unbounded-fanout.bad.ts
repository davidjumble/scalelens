import axios from 'axios';

const notify = async (userId: string) => {
  await axios.post('https://notify.example.com/send', { userId }, { timeout: 2000 });
};

export async function notifyAll(userIds: string[]) {
  // Every user becomes a request at the same moment.
  await Promise.all(userIds.map((id) => notify(id)));
}

export async function notifyAllByReference(userIds: string[]) {
  const sends = userIds.map(notify);
  await Promise.allSettled(sends);
}

export async function fetchAll(urls: string[]) {
  return Promise.all(Array.from(urls, (u) => fetch(u, { signal: AbortSignal.timeout(1000) })));
}
