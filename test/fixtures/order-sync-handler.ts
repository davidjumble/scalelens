import type { SQSHandler } from 'aws-lambda';
import axios from 'axios';
import got from 'got';

const INVENTORY_URL = process.env.INVENTORY_URL ?? 'https://inventory.example.com';
const PRICING_URL = process.env.PRICING_URL ?? 'https://pricing.example.com';
const CRM_URL = process.env.CRM_URL ?? 'https://crm.example.com/api';

interface OrderItem { sku: string; quantity: number }
interface Order { orderId: string; customerId: string; items: OrderItem[] }

// An API client class with its own axios instance (and no timeout).
class InventoryClient {
    private readonly http = axios.create({ baseURL: INVENTORY_URL });

    async reserve(sku: string, quantity: number): Promise<boolean> {
        const response = await this.http.post('/reservations', { sku, quantity });
        return response.status === 201;
    }
}

const inventory = new InventoryClient();

const getPrice = async (sku: string): Promise<number> => {
    const res = await fetch(`${PRICING_URL}/prices/${sku}`);
    if (!res.ok) return 0;
    const body = (await res.json()) as { price: number };
    return body.price;
};

const priceOrder = async (order: Order): Promise<number> => {
    const prices = await Promise.all(order.items.map((item) => getPrice(item.sku)));
    return prices.reduce((sum, price, i) => sum + price * order.items[i]!.quantity, 0);
};

const syncCustomer = async (customerId: string): Promise<void> => {
    await got.post(`${CRM_URL}/customers/${customerId}/sync`, { json: {}, timeout: { request: 3000 } });
};

export const handler: SQSHandler = async (event) => {
    const orders: Order[] = event.Records.map((record) => JSON.parse(record.body));

    // Reserve stock for every item of every order, all at once.
    const reservations: Promise<boolean>[] = [];
    for (const order of orders) {
        for (const item of order.items) {
            reservations.push(inventory.reserve(item.sku, item.quantity));
        }
    }
    await Promise.all(reservations);

    const totals = await Promise.all(orders.map(priceOrder));
    console.log(`priced ${totals.length} orders`);

    // Fire-and-forget: nobody awaits these.
    orders.forEach(async (order) => {
        await syncCustomer(order.customerId);
    });
};
