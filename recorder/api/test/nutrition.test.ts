// Calories: receipt items matched to nutrition facts, and onto /live.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Order, recordAnswer, recordHandOrder } from "../src/orders.ts";
import type { RoutePlan } from "../src/plan.ts";
import { foodOf, itemsEaten, nutrition } from "../src/receipts/nutrition.ts";
import { ingestReceipt } from "../src/receipts/store.ts";
import { setup, TOKEN } from "./helpers.ts";
import { direct, resolver, signed } from "./receipt-helpers.ts";

const facts = (calories: number, more = {}) => ({ calories, protein_g: 1, carbs_g: 2, fat_g: 0.1, sodium_mg: 5, iron_mg: 9, ...more });
const FILE = { "Apple Slices": facts(15), "Small French Fries": facts(230), "Large Diet Coke®": facts(0) };

test("names match whatever their ®, capitals and spaces", () => {
  const look = nutrition({ ...FILE, "Small Sprite": facts(190), "McDonald's Thing": facts(1) }, {});
  for (const name of ["Large Diet Coke", "Large Diet Coke®", "LARGE  DIET COKE™ "]) assert.equal(look(name)?.calories, 0, name);
  assert.equal(look("Small Sprite®")?.calories, 190);
  assert.equal(look("McDonald’s Thing")?.calories, 1);
  for (const name of ["Diet Coke", "Medium Sprite", "Sprite", ""]) assert.equal(look(name), null, name);
});

test("a receipt's other name for an item", () => {
  assert.equal(nutrition(FILE, { "Sm Fry": "Small French Fries" })("SM FRY")?.calories, 230);
  assert.throws(() => nutrition(FILE, { "Sm Fry": "Small Fries" }), /no "Small Fries"/);
  assert.throws(() => nutrition({ ...FILE, "large diet coke": facts(1) }, {}), /more than one/);
  assert.throws(() => nutrition({ "Apple Slices": { calories: 15 } }, {}), /no protein_g/);
});

test("an unknown item has no numbers, and the rest are for all of qty", () => {
  assert.deepEqual(foodOf([{ name: "Apple Slices", qty: 3 }, { name: "Grimace Shake", qty: 1 }], nutrition(FILE, {})), [
    { name: "Apple Slices", qty: 3, nutrition: { calories: 45, carbsG: 6, fatG: 0.3, proteinG: 3, sodiumMg: 15 } },
    { name: "Grimace Shake", qty: 1, nutrition: null },
  ]);
});

test("which receipts were eaten", () => {
  const order = (id: string, kind: Order["kind"], eaten: boolean | null, name: string): Order =>
    ({ id, kind, eaten, ts: 1, storeId: "a", storeName: "A", items: kind === "hand" ? [] : [{ name, qty: 1 }], answeredAt: eaten === null ? null : 2 });
  const names = (...all: Order[]) => itemsEaten(all, "a")?.map((i) => i.name) ?? null;
  assert.deepEqual(names(order("1", "receipt", false, "Dropped"), order("2", "receipt", true, "Eaten")), ["Eaten"]);
  assert.deepEqual(names(order("1", "receipt", true, "One"), order("2", "receipt", true, "Two")), ["One", "Two"]);
  assert.deepEqual(names(order("1", "receipt", true, "One"), order("2", "receipt", null, "Later")), ["One"]);
  assert.deepEqual(names(order("1", "hand", true, ""), order("2", "receipt", null, "Late")), ["Late"]);
  assert.equal(names(order("1", "hand", true, "")), null);
  assert.equal(names(order("1", "receipt", null, "Not yet")), null);
});

const PLAN: RoutePlan = {
  stores: [{ id: "3095", name: "NYC 4040 B", address: "4040 Broadway", lat: 40.842, lon: -73.939, arrive: null, depart: null }],
  track: [],
};

test("the real receipt, on /live with the real nutrition file", async () => {
  // Not in the Nix build, which has only this package.
  const { existsSync } = await import("node:fs");
  const { loadNutrition } = await import("../src/receipts/nutrition.ts");
  const path = new URL("../../../data/mcd-nutrition.json", import.meta.url).pathname;
  const look = existsSync(path) ? loadNutrition(path) : nutrition(FILE, {});
  const { app, db, receiptsDir } = await setup({ ingestToken: TOKEN, nutrition: look, plan: PLAN });
  const raw = Buffer.from(await signed(direct(undefined, "<r1@mcdonalds>")), "latin1");
  await ingestReceipt({ db, dir: receiptsDir, resolver }, raw, "mcd-zach-rose@mctrot.nyc");
  const live = async () => (await app.inject({ url: "/live" })).json();
  assert.deepEqual((await live()).visits, [], "ordered, not eaten");
  recordHandOrder(db, "h1", "3095", 1);
  recordAnswer(db, PLAN, { orderId: "h1", eaten: true, ts: 2 });
  const { food } = (await live()).visits[0];
  assert.deepEqual(food.map((i: { nutrition: { calories: number } }) => i.nutrition.calories), [15, 230, 0]);
});
