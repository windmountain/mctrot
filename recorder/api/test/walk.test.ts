import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { openDb } from "../src/db.ts";
import { apply } from "../src/dislocate.ts";
import { recordAnswer, recordHandOrder } from "../src/orders.ts";
import { saveWeather } from "../src/weather.ts";
import { DELAY, loadWalkMap, stepWalk, type WalkMap, walkSince } from "../src/walk.ts";

// Open pavement, two McDonald's 400 m apart on one street, and a trotter who
// walks between them at 1.3 m/s, with a fix every 10 s.
const MINUTE = 60_000;
const T0 = Date.parse("2027-01-02T10:00:00Z");
const code = process.env.MCTROT_WALK_CODE ?? new URL("../../../walk3d/", import.meta.url).pathname;
const size = { west: -400, north: 1000, cols: 800, rows: 1800 };
const files = mkdtempSync(join(tmpdir(), "mctrot-walk-map-"));
writeFileSync(join(files, "map.json"), JSON.stringify({ ...size, stores: [{ id: "1", door: [0, 0] }, { id: "2", door: [0, 400] }] }));
writeFileSync(join(files, "ground.gz"), gzipSync(new Uint8Array(size.cols * size.rows).fill(2)));
const map: WalkMap = {
  ...(await loadWalkMap(code, files)),
  project: (lat, lon) => [lon * 1e4, lat * 1e4], // so the fixes below can be in metres
};
const plan = { stores: ["1", "2"].map((id) => ({ id, name: id, address: "", lat: 0, lon: 0, arrive: null, depart: null })), track: [] };

// Where they are, m up the street, s after T0: 200 m to the first, 3 minutes inside, on to the second, 4 minutes, and away.
const REACH = 200 / 1.3;
const legs: [number, number][] = [[0, -200], [REACH, 0], [REACH + 180, 0], [REACH + 180 + 400 / 1.3, 400], [REACH + 420 + 400 / 1.3, 400], [REACH + 420 + 800 / 1.3, 800]];
const upTo = legs.at(-1)![0];
function place(s: number) {
  const i = Math.max(1, legs.findIndex(([t]) => t >= s));
  const [[a, p], [b, q]] = [legs[i - 1]!, legs[i]!];
  return p + ((q - p) * (s - a)) / (b - a);
}
function setup({ lostFrom = Infinity, lostTo = Infinity } = {}) {
  const { db } = openDb(":memory:");
  const put = db.prepare("insert or ignore into points (ts, lat, lon, accuracy, received_at) values (?, ?, 0, 6, ?)");
  let sent = 0;
  const play = (now: number) => {
    for (; sent <= upTo && T0 + sent * 1000 <= now; sent += 10) {
      if (sent > lostFrom && now < T0 + lostTo * 1000) break; // stuck on the phone
      put.run(T0 + sent * 1000, place(sent) / 1e4, now);
    }
  };
  return { db, play };
}
const run = (day: ReturnType<typeof setup>, from: number, to: number, each = (_: number) => {}) => {
  for (let now = from; now <= to; now += 15_000) {
    day.play(now);
    while (stepWalk(day.db, plan, map, now));
    each(now);
  }
};

test("nothing until 20 minutes after, then a bit at a time, never changed", () => {
  const day = setup();
  recordHandOrder(day.db, "a", "1", T0 + MINUTE);
  recordHandOrder(day.db, "b", "2", T0 + 6 * MINUTE);
  const seen = new Map<number, string>();
  let after = 0;
  run(day, T0, T0 + upTo * 1000 + DELAY, (now) => {
    const w = walkSince(day.db, plan, after, now);
    for (const p of w.line) {
      assert.ok(p[2] <= now - DELAY && p[2] > after);
      seen.set(p[2], String(p));
      after = p[2];
    }
    for (const s of w.stops) assert.ok(s.arrive <= now - DELAY);
  });
  const all = walkSince(day.db, plan, 0, T0 + upTo * 1000 + DELAY);
  assert.deepEqual(all.line.map(String), [...seen.values()]);
  assert.equal(all.stops.length, 2);
  for (const [i, at] of [REACH, REACH + 180 + 400 / 1.3].entries()) {
    const s = all.stops[i]!;
    assert.ok(Math.abs(s.arrive - T0 - at * 1000) < 6000, `in ${(s.arrive - T0) / 1000}, really ${at}`);
    assert.ok(Math.abs(s.depart! - s.arrive - [180, 240][i]! * 1000) < 10_000);
    assert.ok(s.away![1]! > 0.9, "off up the street");
  }
  // At the walker's pace all the way: no jumps where the bits join.
  all.line.slice(1).forEach((p, i) => {
    const q = all.line[i]!;
    assert.ok(Math.hypot(p[0] - q[0], p[1] - q[1]) < 1 + (2.5 * (p[2] - q[2])) / 1000);
  });
});

test("GPS that comes late stops the walk, and then it carries on from there", () => {
  const day = setup({ lostFrom: 250, lostTo: 250 + 30 * 60 });
  recordHandOrder(day.db, "a", "1", T0 + MINUTE);
  const stuck = T0 + 250_000 + 29 * MINUTE;
  run(day, T0, stuck);
  const before = walkSince(day.db, plan, 0, stuck);
  assert.ok(before.until! <= T0 + 251_000);
  assert.equal(before.stops[0]!.depart, null); // inside, and no telling when they leave
  run(day, stuck, stuck + 25 * MINUTE);
  const after = walkSince(day.db, plan, 0, stuck + 25 * MINUTE);
  assert.deepEqual(after.line.slice(0, before.line.length), before.line);
  assert.ok(after.stops[0]!.depart! > before.until!);
  assert.equal(after.line.at(-1)![1] > 700, true);
});

test("the count goes up when it's eaten, 20 minutes behind like the rest; the last one ends the walk", () => {
  const day = setup();
  recordHandOrder(day.db, "a", "1", T0 + MINUTE);
  recordHandOrder(day.db, "b", "2", T0 + 6 * MINUTE);
  const [first, second] = [T0 + 7 * MINUTE, T0 + 16 * MINUTE];
  const eaten = (now: number) => walkSince(day.db, plan, 0, now).eaten.map((e) => e.storeId);
  run(day, T0, second + DELAY - MINUTE, (now) => {
    if (now === first) recordAnswer(day.db, plan, { orderId: "a", eaten: true, ts: now });
    if (now === second) recordAnswer(day.db, plan, { orderId: "b", eaten: true, ts: now });
    if (now >= first && now < first + DELAY) assert.deepEqual(eaten(now), []);
  });
  assert.deepEqual(eaten(second + DELAY - MINUTE), ["1"]);
  assert.equal(walkSince(day.db, plan, 0, second + DELAY - MINUTE).over, false);
  run(day, second + DELAY - MINUTE, second + DELAY + 5 * MINUTE);
  const end = walkSince(day.db, plan, 0, second + DELAY + 5 * MINUTE);
  assert.deepEqual([end.over, end.until, end.eaten.length], [true, second, 2]);
});

test("no walk without an order, and moving the points starts it over", () => {
  const day = setup();
  const late = T0 + upTo * 1000 + DELAY;
  run(day, T0, late);
  assert.equal(walkSince(day.db, plan, 0, late).start, null);
  recordHandOrder(day.db, "a", "1", T0 + MINUTE);
  run(day, late, late);
  assert.ok(walkSince(day.db, plan, 0, late).line.length > 100);
  apply(day.db);
  assert.equal(walkSince(day.db, plan, 0, late).line.length, 0);
});

test("the pavement and the wind go with it: wet from the rain before, and on to the next reading", () => {
  const day = setup();
  recordHandOrder(day.db, "a", "1", T0 + MINUTE);
  const end = T0 + 15 * MINUTE + DELAY;
  for (let ts = T0 - 60 * MINUTE; ts <= end; ts += 15 * MINUTE) {
    const raining = ts <= T0 - 30 * MINUTE;
    saveWeather(day.db, { current: { time: ts / 1000, temperature_2m: 41, relative_humidity_2m: 90, precipitation: raining ? 0.02 : 0, weather_code: raining ? 61 : 3, cloud_cover: 100, wind_speed_10m: 10, wind_direction_10m: 320, ...(ts === T0 - 30 * MINUTE ? {} : { visibility: 1000 }) } }, ts + 1);
  }
  assert.deepEqual(walkSince(day.db, plan, 0, T0).ground, [], "no walk yet");
  run(day, T0, end);
  const { ground, wind, visibility, start, until } = walkSince(day.db, plan, 0, end);
  assert.ok(ground.length >= 2 && ground[0]![0] <= start! && ground.at(-1)![0] >= until! && ground.at(-1)![0] <= end);
  assert.deepEqual(wind.map((w) => w[0]), ground.map((g) => g[0]));
  assert.deepEqual(visibility, wind.map(([ts]) => [ts, 305]));
  assert.deepEqual(wind[0]!.slice(1), [4.47, 320]);
  assert.ok(ground[0]![1] > 0.5 && ground[0]![2] === 0 && ground.at(-1)![1] < ground[0]![1], JSON.stringify(ground));
});

test("orders, jogging, names and the temperature come too, and nothing from the last 20 minutes", () => {
  const day = setup();
  // The phone says 3 m/s for a minute between the two.
  const jog = [T0 + 400_000, T0 + 460_000] as const;
  recordHandOrder(day.db, "a", "1", T0 + MINUTE);
  recordHandOrder(day.db, "b", "2", T0 + 6 * MINUTE);
  for (const ts of [T0 - 15 * MINUTE, T0, T0 + 15 * MINUTE]) saveWeather(day.db, { current: { time: ts / 1000, temperature_2m: 38, apparent_temperature: 31 } }, ts + 1);
  const eaten = T0 + 7 * MINUTE;
  run(day, T0, T0 + upTo * 1000 + DELAY, (now) => {
    day.db.prepare("update points set speed = case when ts between ? and ? then 3 else 1 end").run(...jog);
    if (now === eaten) recordAnswer(day.db, plan, { orderId: "a", eaten: true, ts: now });
    const w = walkSince(day.db, plan, 0, now);
    for (const o of w.orders) assert.ok(o.at <= now - DELAY && (o.answer === null || o.answer.at <= now - DELAY));
    for (const [, to] of w.jogs) assert.ok(to <= now - DELAY);
  });
  const w = walkSince(day.db, plan, 0, T0 + upTo * 1000 + DELAY);
  assert.deepEqual(w.names, [{ id: "1", name: "1" }, { id: "2", name: "2" }]);
  assert.deepEqual(w.orders, [
    { storeId: "1", at: T0 + MINUTE, items: [], answer: { eaten: true, at: eaten } },
    { storeId: "2", at: T0 + 6 * MINUTE, items: [], answer: null },
  ]);
  assert.equal(w.jogs.length, 1);
  assert.ok(Math.abs(w.jogs[0]![0] - jog[0]) <= 10_000 && Math.abs(w.jogs[0]![1] - jog[1]) <= 10_000, String(w.jogs));
  assert.deepEqual(w.feels[0]!.slice(1), [38, 31]);
});
