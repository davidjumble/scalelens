import axios from 'axios';
import got from 'got';

const api = axios.create({ baseURL: 'https://api.example.com', timeout: 5000 });
const requestConfig = { timeout: 3000 };

export async function getUser(id: string) {
  return axios.get(`https://api.example.com/users/${id}`, { timeout: 5000 });
}

export async function createOrder(order: unknown) {
  return axios.post('https://api.example.com/orders', order, requestConfig);
}

export async function viaInstance(id: string) {
  return api.get(`/things/${id}`);
}

export async function fetchWithSignal(url: string) {
  return fetch(url, { signal: AbortSignal.timeout(5000) });
}

export async function withGot(url: string) {
  return got(url, { timeout: { request: 5000 } }).json();
}

// Options we can't see into: no finding either way.
export async function opaque(url: string, options: RequestInit) {
  return fetch(url, options);
}
