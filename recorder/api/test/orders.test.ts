// Orders (receipts, or made by hand) and whether they were eaten.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { RoutePlan } from "../src/plan.ts";
import { meals, openOrders, orders, recordAnswer, recordHandOrder, storeNumber } from "../src/orders.ts";
import { ingestReceipt } from "../src/receipts/store.ts";
import { auth, feature, setup } from "./helpers.ts";
import { direct, resolver, signed } from "./receipt-helpers.ts";

type App = Awaited<ReturnType<typeof setup>>;
const post = (s: App, url: string, payload: object) => s.app.inject({ method: "POST", url, headers: auth, payload });
const cards = async (s: App) => (await s.app.inject({ url: "/orders", headers: auth })).json();
const live = async (s: App) => (await s.app.inject({ url: "/live" })).json();

// The real receipt is from store 3095.
const RECEIPT_PLAN: RoutePlan = {
  stores: [
    { id: "3095", name: "NYC 4040 B", address: "4040 Broadway", lat: 40.842, lon: -73.939, arrive: null, depart: null },
    { id: "3364", name: "103", address: "1872 3rd Ave", lat: 40.79, lon: -73.946, arrive: null, depart: null },
  ],
  track: [],
};
async function withReceipt(id = "<r1@mcdonalds>") {
  const s = await setup();
  const got = await ingestReceipt({ db: s.db, dir: s.receiptsDir, resolver }, Buffer.from(await signed(direct(undefined, id)), "latin1"), "mcd-zach-rose@mctrot.nyc");
  assert.equal(got.result, "stored");
  return s;
}

test("the merchant ID has the national store number", () => {
  assert.equal(storeNumber("MCD-US-3095"), "3095");
  assert.equal(storeNumber("MCD-US-03095"), "3095");
  assert.equal(storeNumber("MCD-CA-1"), null);
  assert.equal(storeNumber(null), null);
});

test("a receipt is an order at its store, with what was bought", async () => {
  const { db } = await withReceipt();
  const [order] = orders(db, RECEIPT_PLAN);
  assert.equal(order!.storeId, "3095");
  assert.equal(order!.storeName, "NYC 4040 B");
  assert.ok(order!.items.length > 0 && order!.items.every((i) => i.name && i.qty > 0));
  assert.equal(order!.eaten, null);
  assert.equal(openOrders([order!]).length, 1);
});

test("a receipt counts once it's eaten, at the moment that was tapped", async () => {
  const { db } = await withReceipt();
  const ordered = orders(db, RECEIPT_PLAN)[0]!.ts;
  assert.deepEqual(meals(orders(db, RECEIPT_PLAN)), []);
  assert.equal(recordAnswer(db, RECEIPT_PLAN, { orderId: "<r1@mcdonalds>", eaten: true, ts: ordered + 600_000 }), "recorded");
  assert.deepEqual(meals(orders(db, RECEIPT_PLAN)), [{ storeId: "3095", orderedAt: ordered, eatenAt: ordered + 600_000 }]);
  assert.deepEqual(openOrders(orders(db, RECEIPT_PLAN)), []);
});

test("a receipt from a store not in the plan asks which it was", async () => {
  const { db } = await withReceipt();
  const other: RoutePlan = { ...RECEIPT_PLAN, stores: RECEIPT_PLAN.stores.slice(1) };
  assert.equal(orders(db, other)[0]!.storeId, null);
  const answer = { orderId: "<r1@mcdonalds>", eaten: true, ts: 5 };
  assert.equal(recordAnswer(db, other, answer), "no-store");
  assert.equal(recordAnswer(db, other, { ...answer, storeId: "3364" }), "recorded");
  assert.equal(meals(orders(db, other))[0]!.storeId, "3364");
});

test("a receipt that came after the order was made by hand doesn't ask again", async () => {
  const { db } = await withReceipt();
  recordHandOrder(db, "h1", "3095", 1);
  assert.equal(openOrders(orders(db, RECEIPT_PLAN)).length, 2);
  recordAnswer(db, RECEIPT_PLAN, { orderId: "h1", eaten: true, ts: 2 });
  assert.deepEqual(openOrders(orders(db, RECEIPT_PLAN)), []);
  assert.equal(meals(orders(db, RECEIPT_PLAN)).length, 1);
});

test("an order made by hand: card, then eaten, then on /live", async () => {
  const s = await setup();
  const order = { id: "h1", storeId: "b", ts: 1000 };
  assert.equal((await post(s, "/orders", order)).statusCode, 201);
  assert.equal((await post(s, "/orders", order)).statusCode, 200, "a retry is recorded once");
  const { orders: open } = await cards(s);
  assert.deepEqual(open.map((o: { id: string; storeName: string }) => [o.id, o.storeName]), [["h1", "B"]]);
  assert.deepEqual((await live(s)).visits, [], "ordering isn't eating");

  assert.equal((await post(s, "/answers", { orderId: "h1", eaten: true, ts: 9000 })).statusCode, 200);
  assert.deepEqual((await live(s)).visits, [{ tapTs: 9000, orderedAt: 1000, status: "matched", storeId: "b", food: null }]);
  assert.deepEqual((await cards(s)).orders, []);
});

test("Not Eaten doesn't count; ordering there again does", async () => {
  const s = await setup();
  await post(s, "/orders", { id: "h1", storeId: "b", ts: 1000 });
  await post(s, "/answers", { orderId: "h1", eaten: false, ts: 2000 });
  assert.deepEqual((await live(s)).visits, []);
  assert.deepEqual((await cards(s)).orders, []);
  await post(s, "/orders", { id: "h2", storeId: "b", ts: 3000 });
  assert.equal((await cards(s)).orders.length, 1);
  await post(s, "/answers", { orderId: "h2", eaten: true, ts: 4000 });
  assert.equal((await live(s)).visits[0].tapTs, 4000);
});

test("two unfinished orders don't get mixed up", async () => {
  const s = await setup();
  await post(s, "/orders", { id: "h1", storeId: "a", ts: 1000 });
  await post(s, "/orders", { id: "h2", storeId: "b", ts: 2000 });
  await post(s, "/answers", { orderId: "h2", eaten: true, ts: 3000 });
  await post(s, "/answers", { orderId: "h1", eaten: true, ts: 4000 });
  assert.deepEqual((await live(s)).visits.map((v: { storeId: string }) => v.storeId), ["b", "a"]);
});

test("an answer can be changed, and a late retry can't change it back", async () => {
  const s = await setup();
  await post(s, "/orders", { id: "h1", storeId: "a", ts: 1000 });
  await post(s, "/answers", { orderId: "h1", eaten: true, ts: 2000 });
  await post(s, "/answers", { orderId: "h1", eaten: false, ts: 3000 });
  assert.equal((await live(s)).visits.length, 0);
  await post(s, "/answers", { orderId: "h1", eaten: true, ts: 2000 });
  assert.equal((await live(s)).visits.length, 0);
  await post(s, "/answers", { orderId: "h1", eaten: true, ts: 4000 });
  assert.equal((await live(s)).visits.length, 1);
});

test("the stores to pick from: nearest first, saying which are done", async () => {
  const s = await setup();
  await post(s, "/ingest", { locations: [feature(new Date().toISOString(), -73.986, 40.732)] }); // at C
  await post(s, "/orders", { id: "h1", storeId: "b" });
  await post(s, "/answers", { orderId: "h1", eaten: true });
  const { stores } = await cards(s);
  assert.equal(stores[0].id, "c");
  assert.deepEqual(stores.filter((x: { eaten: boolean }) => x.eaten).map((x: { id: string }) => x.id), ["b"]);
});

test("bad orders and answers are refused", async () => {
  const s = await setup();
  assert.equal((await post(s, "/orders", { id: "h1", storeId: "zzz" })).statusCode, 400);
  assert.equal((await post(s, "/orders", { storeId: "a" })).statusCode, 400);
  assert.equal((await post(s, "/answers", { orderId: "nope", eaten: true })).statusCode, 404);
  assert.equal((await post(s, "/answers", { orderId: "h1" })).statusCode, 400);
  for (const [method, url] of [["GET", "/orders"], ["POST", "/orders"], ["POST", "/answers"], ["DELETE", "/orders/h1"]] as const)
    assert.equal((await s.app.inject({ method, url })).statusCode, 401, `${method} ${url}`);
});
