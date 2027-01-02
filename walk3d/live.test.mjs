// The live walk as the page gets it, a bit at a time: January 2's plan, from
// SHORTY to the second McDonald's after, given out as the recorder would.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { createIsland, onIsland } from "./island.js";
import { placeAt } from "./delay.js";
import { attemptOf, createLive, dayOf, isOn } from "./live.js";
import { createWorld } from "./scene.js";

globalThis.ProgressEvent ??= class {};
const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const city = read("baked/island/city.json");
const island = createIsland(city, async (key) => read(`baked/island/${key}.json`));
const day = read("baked/walks/2027-01-02.json");
const DELAY = 20 * 60_000;

const first = day.stops.findIndex((s) => s.name === "SHORTY");
const stops = day.stops.slice(first, first + 3).map(({ store, arrive, depart }) => ({ store, arrive, depart }));
const [FROM, TO] = [stops[0].arrive - 90_000, stops[2].depart + 30_000];
const line = day.line.filter((p) => p[2] >= FROM && p[2] <= TO);
const whole = onIsland(island, { line, stops }).walk;
for (let ms = FROM; ms <= TO; ms += 60_000) {
  const { x, n } = whole.at(ms);
  for (let k = 0; k < 40 && !island.update(x, n, 1e9); k++) await new Promise((r) => setTimeout(r));
}

// The recorder, 20 minutes on. lost: from when to when nothing new came.
// told: ms before the trotter leaves that it's known.
function recorder({ lost = [Infinity, Infinity], told = Infinity } = {}) {
  const r = { now: FROM + DELAY };
  r.ask = async (after) => {
    const shown = r.now - DELAY;
    const until = Math.min(TO, shown > lost[0] && shown < lost[1] ? lost[0] : shown);
    return {
      now: r.now, delay: DELAY, total: 43, start: FROM, until, over: until === TO, weather: "rain", ground: [[FROM - 60_000, 0, 0, 0, 0], [FROM + 60_000, 1, 0, 0.8, 2]], wind: [[FROM - 60_000, 2, 350], [FROM + 60_000, 4, 20]], visibility: [[FROM - 60_000, 100], [FROM + 60_000, 10_000]],
      line: [...line.filter((p) => p[2] < until), [...placeAt(line, until), until, line.findLast((p) => p[2] <= until)[3]]].filter((p) => p[2] > after),
      stops: stops.filter((s) => s.arrive <= until).map((s) => ({ storeId: city.stores[s.store].id, arrive: s.arrive, depart: s.depart - told <= until ? s.depart : null, away: null })),
      eaten: stops.filter((s) => s.depart + 60_000 <= until).map((s) => ({ storeId: city.stores[s.store].id, eatenAt: s.depart + 60_000 })),
    };
  };
  return r;
}
// Watches it all, a frame every 50 ms, asking every 15 s. frame(ms) for each.
async function watch(server, setUp, frame) {
  const live = createLive(city.stores, server.ask, () => server.now - 5e11); // our clock is years off
  while (!live.ready()) (server.now += 15_000), await live.ask();
  const place = onIsland(island, live.walk);
  const extra = await setUp(place, live);
  let ms = live.front();
  for (let i = 1; !live.over || ms < live.front(); i++) {
    server.now += 50;
    if (i % 300 === 0 && !live.over && (await live.ask())) place.grow(live.walk);
    const was = ms;
    ms = live.next(ms, 0.05);
    frame({ ms, was, place, live, extra });
    assert.ok(i < 200_000, "never ends");
  }
  return live;
}

test("piece by piece, the trotter's where they'd be if it had all been known", async () => {
  let worst = 0;
  let held = 0;
  let last = 0;
  const live = await watch(recorder(), async (place) => place.walk, ({ ms, was, extra: walk }) => {
    const [a, b] = [walk.at(ms), whole.at(ms)];
    if (ms < TO - 1000) worst = Math.max(worst, Math.hypot(a.x - b.x, a.n - b.n));
    if (ms === was) held++;
    assert.ok(a.stride >= last - 1e-6, "backwards");
    last = a.stride;
  });
  assert.ok(worst < 0.5, `${worst} m`);
  assert.ok(held < 20, `${held} frames stood still`);
  assert.equal(live.eatenBy(stops[1].depart), 1);
  assert.equal(live.weather, "rain");
  const wet = (ms) => live.groundAt(ms);
  assert.deepEqual(wet(FROM), { road: { water: 0.5, snow: 0 }, walk: { water: 0.4, snow: 1 } });
  assert.equal(Math.round(live.visibilityAt(FROM)), 1000);
  assert.deepEqual(live.windAt(FROM), { speed: 3, from: 5 }); // by way of north
  assert.equal(wet(FROM - 1e6).road.water, 0);
  assert.equal(wet(TO).walk.snow, 2);
  assert.equal(createLive(city.stores, null).groundAt(FROM), null);
});

test("no GPS for 3 minutes: the trotter waits, then jogs till they've caught up", async () => {
  const from = stops[0].depart + 60_000;
  let [stood, jogged, most] = [0, 0, 0];
  await watch(recorder({ lost: [from, from + 80_000] }), async () => {}, ({ ms, was }) => {
    if (ms === was) stood += 0.05;
    if (ms - was > 60) jogged += 0.05;
    most = Math.max(most, ms - was);
  });
  assert.ok(stood > 20 && jogged > 20 && most < 95, `${stood} s, ${jogged} s, ${most} ms`);
});

test("inside with no telling when they'll leave, the camera waits, and is back in time", async () => {
  for (const told of [60_000, 30_000]) {
    const glb = readFileSync(new URL("./trotter.glb", import.meta.url));
    const model = await new GLTFLoader().parseAsync(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.length), "");
    let last = null;
    let fastest = 0;
    let when = 0;
    const live = await watch(recorder({ told }), async (place, live) => {
      const world = createWorld(place, model);
      world.jump(live.front());
      return world;
    }, ({ ms, was, extra: world }) => {
      world.update(ms, 0.05, ms / 1000);
      const p = world.camera.position.clone();
      if (last && ms - was < 60 && ms > stops[0].arrive) {
        const v = p.distanceTo(last) / 0.05;
        if (v > fastest) (fastest = v), (when = (ms - stops.findLast((s) => s.arrive <= ms).depart) / 1000);
      }
      last = p;
    });
    assert.ok(live.over);
    assert.ok(fastest < 9, `known ${told / 1000} s before: ${fastest.toFixed(1)} m/s, ${when.toFixed(1)} s after leaving`);
  }
});

test("a 6-minute hole is jogged off too; only a longer one is jumped", async () => {
  const server = recorder();
  const live = createLive(city.stores, server.ask, () => server.now);
  server.now += 16 * 60_000;
  await live.ask();
  assert.ok(live.next(live.front() - 6 * 60_000, 1) < live.front() - 5 * 60_000);
  assert.equal(live.next(live.front() - 11 * 60_000, 1), live.front());
});

test("another walk, or one that's over", async () => {
  const server = recorder();
  const live = createLive(city.stores, server.ask, () => server.now);
  server.now = TO + DELAY + 1000;
  await live.ask();
  assert.ok(live.over);
  assert.equal(live.front(), TO);
  live.take({ ...(await server.ask(0)), start: FROM + 1 });
  assert.ok(live.replaced);
});

test("an attempt's address is for its own day's walk, New York time", () => {
  assert.deepEqual(["/zach-rose/2027-01-01", "/zach-rose/2027-01-01/", "/walk/", "/"].map(dayOf), ["2027-01-01", "2027-01-01", null, null]);
  assert.equal(dayOf("/zach-rose/2027-01-02/3d"), "2027-01-02");
  assert.equal(dayOf("/zach-rose/2027-01-02/map"), null);
  assert.deepEqual(["/zach-rose/2027-01-02/3d", "/zach-rose/2027-01-01", "/walk/"].map(attemptOf), ["/zach-rose/2027-01-02", null, null]);
  assert.ok(isOn("2027-01-01", Date.parse("2027-01-01T23:59:00-05:00")));
  assert.ok(!isOn("2027-01-01", Date.parse("2027-01-02T04:45:00-05:00")));
});
