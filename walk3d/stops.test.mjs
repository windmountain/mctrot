// When the trotter went in and out, from GPS: made-up walks, then Nov 21's.
// Needs what walkable.mjs and island.mjs bake.
import assert from "node:assert/strict";
import { test } from "node:test";
import { doors, raw, visits } from "./snap-nov21.mjs";
import { findStops } from "./stops.js";

const PACE = 1.3;
// Up a straight street past a door at 0, stopping there for `inside` s, with a
// fix every 7 s; GPS wanders while indoors. off: how far the street is from the door.
function walk(inside, { off = 0, pace = PACE, until = Infinity } = {}) {
  const out = [];
  for (let t = 0; t < 2 * (200 / pace) + inside && t < until; t += 7) {
    const there = 200 / pace;
    const indoors = t > there && t < there + inside;
    const y = t <= there ? t * pace - 200 : indoors ? 0 : (t - there - inside) * pace;
    out.push({ ts: t * 1000, x: off + (indoors ? 25 * Math.sin(t) : 0), y: y + (indoors ? 20 * Math.cos(t * 2) : 0), accuracy: indoors ? 45 : 6 });
  }
  return out;
}
const DOOR = [[0, 0]];
const there = (200 / PACE) * 1000;

test("in and out to within a few seconds, however the GPS wanders indoors", () => {
  for (const inside of [60, 100, 300, 700]) {
    const [stop, ...more] = findStops(walk(inside), DOOR);
    assert.equal(more.length, 0);
    assert.ok(Math.abs(stop.arrive - there) < 5000, `in ${stop.arrive - there} ms off`);
    assert.ok(Math.abs(stop.depart - there - inside * 1000) < 5000, `out ${stop.depart - there - inside * 1000} ms off`);
  }
});

test("walking past isn't going in, on either side of the street or slowly", () => {
  for (const off of [0, 15, 30]) for (const pace of [1, 1.3, 1.6]) assert.deepEqual(findStops(walk(0, { off, pace }), DOOR), [], `${off} m, ${pace} m/s`);
});

test("a quick pickup counts if there's an order, and only then", () => {
  assert.deepEqual(findStops(walk(15), DOOR), []);
  const [stop] = findStops(walk(15), DOOR, [{ store: 0, ts: there - 4 * 60_000 }]);
  assert.ok(stop.ordered && stop.depart - stop.arrive >= 15_000);
});

test("still inside: no way of knowing when they'll leave", () => {
  const [stop] = findStops(walk(600, { until: 400 }), DOOR);
  assert.equal(stop.depart, null);
});

test("two McDonald's close together: the one with the order, or the nearest", () => {
  const two = [[0, 0], [0, 35]];
  assert.deepEqual(findStops(walk(120), two).map((s) => s.store), [0]);
  assert.deepEqual(findStops(walk(120), two, [{ store: 1, ts: there }]).map((s) => s.store), [1]);
});

const at = doors.map((d) => d.door);
const last = visits.at(-1).ts;
const day = raw.filter((f) => f.ts <= last);

test("November 21: every check-in is a stop, and nothing's made up", () => {
  const stops = findStops(day, at, visits);
  for (const v of visits) assert.ok(stops.some((s) => s.store === v.store && s.ordered), v.name);
  // Canal St, where they went and found it closed, is the only one more.
  assert.ok(stops.filter((s) => !s.ordered).length <= 2);
  stops.slice(1).forEach((s, i) => assert.ok(s.arrive > stops[i].depart, "one at a time"));
});

test("November 21, 20 minutes behind: the times are known before they're shown", () => {
  const DELAY = 20 * 60_000;
  const final = findStops(day, at, visits);
  let known = 0;
  const late = [];
  for (const s of final.filter((s) => s.depart)) {
    const by = (moment) => findStops(day.filter((f) => f.received <= moment + DELAY), at, visits.filter((v) => v.ts <= moment + DELAY)).find((v) => v.store === s.store && Math.abs(v.arrive - s.arrive) < 5000);
    const going = by(s.arrive);
    const leaving = by(s.depart);
    if (going && leaving?.depart && Math.abs(leaving.depart - s.depart) < 5000) known++;
    else late.push(visits.find((v) => v.store === s.store)?.name ?? s.store);
  }
  console.log(`# ${known} of ${final.length - 1} known in time; not: ${late.join(", ") || "none"}`);
  assert.ok(known >= (final.length - 1) * 0.9);
});
