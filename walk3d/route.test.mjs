// Walks made to order. Needs what island.mjs and legs.mjs bake.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createIsland, onIsland } from "./island.js";
import { legKey, newYork, openLeg, packLeg, readStops, stitch } from "./route.js";

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const city = read("baked/island/city.json");
const { stores } = city;
const leg = (key) => read(`baked/legs/${key}.json`);
const starts = read("baked/legs/starts.json");
const params = (s) => new URLSearchParams(s);
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

test("New York's clock, winter and summer, and over the change", () => {
  assert.equal(new Date(newYork("2027-01-02", 285)).toISOString(), "2027-01-02T09:45:00.000Z");
  assert.equal(new Date(newYork("2027-07-04", 285)).toISOString(), "2027-07-04T08:45:00.000Z");
  assert.equal(new Date(newYork("2027-03-13", 1440 + 600)).toISOString(), "2027-03-14T14:00:00.000Z");
  assert.equal(new Date(newYork("2027-01-02", 1500)).toISOString(), "2027-01-03T06:00:00.000Z");
});

test("a link says where and when", () => {
  const at = (m) => newYork("2027-01-02", m);
  assert.deepEqual(readStops(params("date=2027-01-02&stop=4&stops=4825-285,3364-300-320")), [
    { id: "4825", arrive: at(285), depart: at(289) },
    { id: "3364", arrive: at(300), depart: at(320) },
  ]);
  assert.equal(readStops(params("walk=2026-11-21")), null);
});

test("a broken link says so", () => {
  for (const bad of ["stops=4825-285,3364-300", "date=2027-02-30&stop=4&stops=1-1,2-9", "date=2027-01-02&stop=4&stops=4825-285", "date=2027-01-02&stop=4&stops=4825-285,x", "date=2027-01-02&stop=4&stops=1-300,2-285", "date=2027-01-02&stop=4&stops=1-300,1-385"])
    assert.throws(() => readStops(params(bad)), /This link/, bad);
  assert.throws(() => stitch(readStops(params("date=2027-01-02&stop=4&stops=1-285,3364-300")), stores, leg, starts), /no McDonald's number 1 /);
});

test("a leg comes back as it was packed, either way round", () => {
  const points = [[1, 2, 1], [2, 2, 1], [3, 2, 0], [4.5, 2, 0], [5, 2, 1]];
  assert.deepEqual(openLeg(packLeg(points)), points);
});

test("there's a leg between every two McDonald's, door to door", () => {
  const all = stores.flatMap((a) => stores.filter((b) => +a.id < +b.id).map((b) => [a, b]));
  assert.equal(all.length, 1035);
  for (const [a, b] of all) {
    const line = openLeg(leg(legKey(a.id, b.id)));
    assert.ok(dist(line[0], a.door.map((v) => v / 100)) < 0.02 && dist(line.at(-1), b.door.map((v) => v / 100)) < 0.02, `${a.name} to ${b.name}`);
  }
});

test("no leg goes through a building, or far off the sidewalk", () => {
  // Thinned lines, against the same metre squares they were made on.
  const { west, north, cols } = read("baked/walkable.json");
  const kind = readFileSync(new URL("baked/walkable.bin", import.meta.url));
  const simulator = Object.keys(read("../website/geo/route-legs.json"));
  let [built, points, off] = [0, 0, 0];
  for (const key of simulator) {
    const line = openLeg(leg(key));
    line.slice(5, -5).forEach(([x, y, on]) => {
      points++;
      off += 1 - on;
      if (kind[Math.floor(north - y) * cols + Math.floor(x - west)] === 1) built++;
    });
  }
  console.log(`# ${points} points: ${built} in a building's square, ${((100 * off) / points).toFixed(1)}% off the sidewalk`);
  assert.ok(built / points < 0.0005, `${built} of ${points}`);
  assert.ok(off / points < 0.3);
});

test("any order makes a walk that keeps its times", () => {
  const island = createIsland(city, async (key) => read(`baked/island/${key}.json`));
  let seed = 7;
  const order = stores.map((s) => [(seed = (seed * 48271) % 2147483647), s.id]).sort((a, b) => a[0] - b[0]).map((p) => p[1]);
  const stops = readStops(params(`date=2027-07-04&stop=0&stops=${order.map((id, i) => `${id}-${300 + i * 200}`)}`));
  const { walk } = onIsland(island, stitch(stops, stores, leg, starts));
  assert.deepEqual(walk.stops.map((s) => s.id), order);
  stops.forEach((s, i) => {
    const at = walk.at(s.arrive);
    const { door } = walk.stops[i];
    assert.ok(dist([at.x, at.n], door) < 0.5, `${walk.stops[i].name}: ${dist([at.x, at.n], door)} m off`);
  });
  assert.ok(walk.path.every((p) => p.every(Number.isFinite)));
});

test("stops with no time between them still work", () => {
  const island = createIsland(city, async (key) => read(`baked/island/${key}.json`));
  const { walk } = onIsland(island, stitch(readStops(params("date=2027-01-02&stop=0&stops=4825-285,3364-285,24739-285")), stores, leg, starts));
  for (let ms = walk.start; ms <= walk.end; ms += 250) assert.ok(Number.isFinite(walk.at(ms).x));
  assert.equal(walk.stops.length, 3);
});

test("wherever it starts and goes, the trotter comes from the other side", () => {
  const { west, north, cols } = read("baked/walkable.json");
  const kind = readFileSync(new URL("baked/walkable.bin", import.meta.url));
  let least = Infinity;
  for (const a of stores)
    for (const b of stores) {
      if (a === b) continue;
      const { line, stops: [first] } = stitch(readStops(params(`date=2027-01-02&stop=4&stops=${a.id}-285,${b.id}-600`)), stores, leg, starts);
      const door = line.findIndex((p) => p[2] >= first.arrive);
      const lead = line.slice(0, door + 1);
      const long = lead.reduce((m, p, i) => (i ? m + dist(p, lead[i - 1]) : 0), 0);
      assert.ok(long > 40 && long < 95, `${a.name}: ${long} m`);
      assert.ok(lead.every((p, i) => !i || p[2] > lead[i - 1][2]));
      for (const [x, y] of lead.slice(0, -3)) assert.notEqual(kind[Math.floor(north - y) * cols + Math.floor(x - west)], 1, a.name);
      let [m, i] = [0, door + 1];
      for (; i < line.length - 1 && m < long; i++) m += dist(line[i], line[i + 1]);
      const apart = dist(lead[0], line[i]);
      if (apart < least) least = apart;
      assert.ok(apart > 60, `${a.name} to ${b.name}: ${apart.toFixed(0)} m`);
    }
  console.log(`# at least ${least.toFixed(0)} m between where it starts and where it leaves to`);
});
