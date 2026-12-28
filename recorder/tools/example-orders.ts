// Made-up orders for a simulated walk: one item a McDonald's, mostly Apple
// Slices, with the odd cookie or pie, much as in 2025. The same every time.
// The names are data/mcd-nutrition.json's; only Apple Slices' price is from a
// real receipt.
import type { Receipt } from "../api/src/receipts/parse.ts";
import { storeNumber } from "../api/src/orders.ts";

const SLICES = { name: "Apple Slices", priceCents: 149 };
const COOKIE = { name: "Chocolate Chip Cookie", priceCents: 199 };
const PIE = { name: "Baked Apple Pie", priceCents: 249 };

// Which stops, from 0, aren't slices: spread out over the day, unevenly.
const COOKIES = new Set([6, 13, 24, 31, 42]);
const PIES = new Set([10, 28, 37]);

export const exampleItem = (stop: number) => (COOKIES.has(stop) ? COOKIE : PIES.has(stop) ? PIE : SLICES);

// The order at the walk's nth stop, as the receipt for it.
export function exampleReceipt(id: string, stop: number, store: { id: string; name: string; address: string }, ts: number): Receipt {
  const merchantId = `MCD-US-${store.id}`;
  if (storeNumber(merchantId) !== store.id) throw new Error(`${store.name}'s id isn't a store number: ${store.id}`);
  const item = exampleItem(stop);
  const taxCents = Math.round(item.priceCents * 0.08875);
  return {
    messageId: id,
    sentAt: ts,
    store: { name: store.name, street: store.address, phone: null, merchantId },
    items: [{ ...item, qty: 1, notes: [] }],
    subtotalCents: item.priceCents,
    taxCents,
    totalCents: item.priceCents + taxCents,
  };
}
