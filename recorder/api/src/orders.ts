// Orders, and whether they were eaten: what a McDonald's visit is made of.
//
// Ordering in the McDonald's app sends a receipt here (src/receipts/), and
// each receipt is an order: a card on /post with Eaten and Not Eaten. The
// receipt names the store, so it doesn't matter where the trotter is by the
// time the food's gone. When no receipt comes, /post makes the order by hand.
//
// A McDonald's counts once an order from it is eaten. Not Eaten (dropped,
// say) only closes that order: the McDonald's is still to do, and ordering
// there again makes a new card. Either answer can be changed.
// See recorder/DESIGN.md, "Visits".
import type { Db } from "./db.ts";
import type { RoutePlan, Store } from "./plan.ts";
import { receiptsBetween } from "./receipts/store.ts";
import { metres } from "./visits.ts";

export type Order = {
  id: string; // the receipt's Message-ID, or from the phone
  kind: "receipt" | "hand";
  ts: number; // when it was ordered
  // Null when the receipt couldn't be read, or names a store the plan
  // doesn't have: then I say which when I answer.
  storeId: string | null;
  storeName: string | null; // the plan's name, else the receipt's
  items: { name: string; qty: number }[];
  eaten: boolean | null; // null: not answered yet
  answeredAt: number | null;
};

// "MCD-US-3095" is national store number 3095, which is the plan's id.
export function storeNumber(merchantId: string | null): string | null {
  return /^MCD-US-0*(\d+)$/.exec(merchantId ?? "")?.[1] ?? null;
}

// Every order, oldest first.
export function orders(db: Db, plan: RoutePlan): Order[] {
  const named = new Map(plan.stores.map((s) => [s.id, s.name]));
  type Answer = { order_id: string; store_id: string | null; eaten: number; ts: number };
  const answers = new Map((db.prepare("select * from answers").all() as Answer[]).map((a) => [a.order_id, a]));
  const order = (o: Pick<Order, "id" | "kind" | "ts" | "items">, store: string | null, receiptName: string | null): Order => {
    const a = answers.get(o.id);
    const known = [a?.store_id, store].find((id) => id != null && named.has(id)) ?? null;
    return {
      ...o,
      storeId: known,
      storeName: known === null ? receiptName : named.get(known)!,
      eaten: a ? a.eaten === 1 : null,
      answeredAt: a?.ts ?? null,
    };
  };
  const fromReceipts = receiptsBetween(db, 0, Number.MAX_SAFE_INTEGER).map((r) =>
    order(
      { id: r.id, kind: "receipt", ts: r.sentAt, items: r.items.map(({ name, qty }) => ({ name, qty })) },
      storeNumber(r.store.merchantId),
      r.store.name,
    ),
  );
  const byHand = (db.prepare("select id, store_id, ts from hand_orders").all() as { id: string; store_id: string; ts: number }[]).map(
    (h) => order({ id: h.id, kind: "hand", ts: h.ts, items: [] }, h.store_id, null),
  );
  return [...fromReceipts, ...byHand].sort((a, b) => a.ts - b.ts);
}

// A McDonald's done: the first order eaten there.
export type Meal = { storeId: string; orderedAt: number; eatenAt: number };

export function meals(all: Order[]): Meal[] {
  const first = new Map<string, Meal>();
  for (const o of all) {
    if (!o.eaten || o.storeId === null || o.answeredAt === null) continue;
    const was = first.get(o.storeId);
    if (!was || o.answeredAt < was.eatenAt) first.set(o.storeId, { storeId: o.storeId, orderedAt: o.ts, eatenAt: o.answeredAt });
  }
  return [...first.values()].sort((a, b) => a.eatenAt - b.eatenAt);
}

// What was eaten at a McDonald's that's done, from its receipts: null if
// there are none. A receipt never answered counts when only an order made by
// hand was: it's that order's, and came late (see openOrders).
export function itemsEaten(all: Order[], storeId: string): Order["items"] | null {
  const there = all.filter((o) => o.storeId === storeId);
  const eaten = there.filter((o) => o.eaten);
  const receipts = eaten.some((o) => o.kind === "receipt")
    ? eaten.filter((o) => o.kind === "receipt")
    : eaten.length > 0
      ? there.filter((o) => o.kind === "receipt" && o.eaten === null)
      : [];
  const items = receipts.flatMap((o) => o.items);
  return items.length > 0 ? items : null;
}

// The cards to show: orders not answered yet, unless their McDonald's is done
// already (a receipt that came after I'd made the order by hand).
export function openOrders(all: Order[]): Order[] {
  const done = new Set(meals(all).map((m) => m.storeId));
  return all.filter((o) => o.eaten === null && (o.storeId === null || !done.has(o.storeId)));
}

// The plan's stores for the phone to pick from: nearest to my latest fix
// first, or in the plan's order before there is one.
export function storesNearby(db: Db, plan: RoutePlan, all: Order[]) {
  const done = new Set(meals(all).map((m) => m.storeId));
  const fix = db.prepare("select lat, lon from points order by ts desc limit 1").get() as Pick<Store, "lat" | "lon"> | undefined;
  const stores = plan.stores.map((s) => ({ id: s.id, name: s.name, address: s.address, eaten: done.has(s.id), away: fix ? metres(fix, s) : 0 }));
  return stores.sort((a, b) => a.away - b.away).map(({ away: _, ...s }) => s);
}

// An order made by hand. Returns false if this id was already recorded, so a
// retried upload is harmless.
export function recordHandOrder(db: Db, id: string, storeId: string, ts: number, now = Date.now()): boolean {
  return (
    db.prepare("insert or ignore into hand_orders (id, store_id, ts, received_at) values (?, ?, ?, ?)").run(id, storeId, ts, now)
      .changes === 1
  );
}

// Eaten or not. The latest answer by the phone's clock wins, so a retry of an
// old one can't undo a newer one.
export function recordAnswer(
  db: Db,
  plan: RoutePlan,
  answer: { orderId: string; eaten: boolean; ts: number; storeId?: string },
  now = Date.now(),
): "recorded" | "no-order" | "no-store" {
  const order = orders(db, plan).find((o) => o.id === answer.orderId);
  if (!order) return "no-order";
  if (answer.eaten && order.storeId === null && answer.storeId === undefined) return "no-store";
  db.prepare(
    `insert into answers (order_id, eaten, store_id, ts, received_at) values (?, ?, ?, ?, ?)
     on conflict (order_id) do update set eaten = excluded.eaten,
       store_id = coalesce(excluded.store_id, store_id), ts = excluded.ts, received_at = excluded.received_at
     where excluded.ts >= ts`,
  ).run(answer.orderId, answer.eaten ? 1 : 0, answer.storeId ?? null, answer.ts, now);
  return "recorded";
}

// Only orders made by hand can be deleted, with their answer: a receipt is
// a fact, and Not Eaten is enough to set it aside.
export function deleteHandOrder(db: Db, id: string): boolean {
  return db.transaction(() => {
    const gone = db.prepare("delete from hand_orders where id = ?").run(id).changes === 1;
    if (gone) db.prepare("delete from answers where order_id = ?").run(id);
    return gone;
  })();
}
