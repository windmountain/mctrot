// The live numbers, at moments of a made-up walk: 400 m at 2 m/s to A, 3
// minutes inside, 600 m at 3 m/s to B, 2 minutes inside.
import assert from "node:assert/strict";
import { test } from "node:test";
import { caloriesOf, clock, hudAt, itemsSaid, kindOf, marksAt } from "./hud.js";
import { createLive } from "./live.js";

const T = Date.parse("2027-01-02T10:00:00Z");
const s = (n) => T + n * 1000;
const metres = (t) => (t < 200 ? t * 2 : t < 380 ? 400 : t < 580 ? 400 + (t - 380) * 3 : 1000);
const walk = { start: T, end: s(700), at: (ms) => ({ s: metres((ms - T) / 1000) }), stops: [{ id: "a", arrive: s(200), depart: s(380) }, { id: "b", arrive: s(580), depart: Infinity }] };
const slices = [{ name: "Apple Slices", qty: 2, calories: 30 }];
async function told(more = {}) {
  const live = createLive([], async () => ({
    now: s(700), delay: 0, total: 3, start: T, until: s(700), over: false, line: [], stops: [], weather: null,
    names: ["a", "c", "b"].map((id) => ({ id, name: id.toUpperCase() })),
    eaten: [{ storeId: "a", eatenAt: s(400) }],
    orders: [
      { storeId: "a", at: s(150), items: slices, answer: { eaten: true, at: s(400) } },
      { storeId: "b", at: s(500), items: [], answer: { eaten: false, at: s(650) } },
    ],
    jogs: [[s(380), s(480)]], feels: [[T, 40, 30], [s(600), 30, 20]], wind: [[T, 5, 315]], ...more,
  }), () => 0);
  await live.ask();
  return Object.assign((t) => hudAt(live, walk, s(t)), { marks: (t) => marksAt(live, walk, s(t)) });
}

test("where they are, and what's next: after the last one in the plan, then any missed", async () => {
  const at = await told();
  assert.deepEqual([at(100).at, at(100).next], [null, "A"]);
  assert.deepEqual([at(300).at, at(300).next], ["A", null]);
  assert.deepEqual([at(400).at, at(400).next], [null, "C"]);
  assert.equal(at(600).at, "B");
});

test("on the map: done once it's eaten, and the one they're at, or next", async () => {
  const { marks } = await told();
  const said = (t) => [[...marks(t).done], marks(t).next];
  assert.deepEqual([100, 300, 390, 400, 600].map(said), [[[], "a"], [[], "a"], [[], "c"], [["a"], "c"], [["a"], "b"]]);
});

test("miles, pace, jogging and time inside", async () => {
  const at = await told();
  const mile = (v) => (1609.344 / v) * 1000;
  assert.ok(Math.abs(at(150).pace - mile(2)) < 1);
  assert.equal(at(10).pace, null, "too soon to say");
  assert.equal(at(300).pace, null, "inside");
  assert.equal(at(390).pace, null, "only just out");
  assert.ok(Math.abs(at(450).pace - mile(3)) < 1, "none of the time inside");
  assert.ok(Math.abs(at(580).average - mile(1000 / 400)) < 1);
  assert.equal(at(700).average, at(580).average, "waiting inside doesn't change it");
  assert.ok(Math.abs(at(700).miles - 1000 / 1609.344) < 1e-9);
  assert.ok(Math.abs(at(430).jogged - 150 / 1609.344) < 1e-9);
  assert.ok(Math.abs(at(700).jogged - 300 / 1609.344) < 1e-9);
  assert.equal(at(700).inside, 300_000);
});

test("an order shows when it's made, then as eaten for a while; Not Eaten takes it away", async () => {
  const at = await told();
  const said = (t) => at(t).orders.map((o) => `${o.storeId} ${o.answer ? "eaten" : "ordered"}`);
  assert.deepEqual(said(100), []);
  assert.deepEqual(said(399), ["a ordered"]);
  assert.deepEqual(said(400), ["a eaten"]);
  assert.deepEqual(said(495), []);
  assert.deepEqual(said(600), ["b ordered"]);
  assert.deepEqual(said(650), []);
  assert.deepEqual([at(399).eaten, at(400).eaten], [0, 1]);
});

test("a receipt that came after the order was made by hand isn't left waiting", async () => {
  const at = await told({ orders: [{ storeId: "a", at: s(160), items: slices, answer: null }] });
  assert.equal(at(399).orders.length, 1);
  assert.equal(at(400).orders.length, 0);
});

test("the air between readings, and nothing at all from a recorder that doesn't say", async () => {
  assert.deepEqual((await told())(300).air, { temperature: 35, feels: 25 });
  const h = (await told({ names: undefined, orders: undefined, jogs: undefined, feels: undefined, wind: undefined }))(450);
  assert.deepEqual([h.next, h.at, h.orders, h.jogged, h.air, h.wind], [null, null, [], 0, null, null]);
});

test("how they're said", () => {
  assert.deepEqual([kindOf({ planned: true }, false), kindOf({ planned: false }, true), kindOf({ planned: false }, false)], ["SIMULATED", "LIVE", "REPLAY"]);
  assert.deepEqual([clock(62_999), clock(3_723_000)], ["1:02", "1:02:03"]);
  assert.equal(itemsSaid([...slices, { name: "Coke", qty: 1, calories: null }]), "Apple Slices × 2, Coke");
  assert.deepEqual([caloriesOf(slices), caloriesOf([]), caloriesOf([{ calories: null }])], [30, null, null]);
});
