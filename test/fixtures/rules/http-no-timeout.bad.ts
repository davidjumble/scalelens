import axios from 'axios';
import got from 'got';

const api = axios.create({ baseURL: 'https://api.example.com' });

export async function getUser(id: string) {
  return axios.get(`https://api.example.com/users/${id}`);
}

export async function createOrder(order: unknown) {
  return axios.post('https://api.example.com/orders', order, { headers: { 'x-id': '1' } });
}

export async function viaInstance(id: string) {
  return api.get(`/things/${id}`);
}

export async function zeroMeansNever(id: string) {
  return axios.get(`/things/${id}`, { timeout: 0 });
}

export async function plainFetch(url: string) {
  return fetch(url, { method: 'POST' });
}

export async function bareFetch(url: string) {
  return fetch(url);
}

export async function withGot(url: string) {
  return got(url).json();
}

// A hung call here is multiplied by every item in flight.
export async function fanOut(ids: string[]) {
  return Promise.all(ids.map((id) => axios.get(`/items/${id}`)));
}
