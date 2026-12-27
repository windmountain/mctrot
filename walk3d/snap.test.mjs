import assert from "node:assert/strict";
import { test } from "node:test";
import { DELAY, placeAt, playhead } from "./delay.js";
import { createSnapper, KIND, settle, goRound } from "./snap.js";

const MIN = 60_000;

test("the live walk runs 20 minutes behind when the GPS comes in time", () => {
  const { shown } = playhead([{ at: 5 * MIN, until: 4 * MIN }, { at: 20 * MIN, until: 60 * MIN }], 0);
  assert.equal(shown[21 * 60], MIN);
  assert.equal(shown[50 * 60], 30 * MIN);
});

test("it waits for late GPS, then catches up without skipping", () => {
  const { shown } = playhead([{ at: 0, until: 10 * MIN }, { at: 40 * MIN, until: 90 * MIN }], 0);
  assert.equal(shown[39 * 60], 10 * MIN); // waiting
  assert.equal(shown[70 * 60], 70 * MIN - DELAY); // caught up
  for (let i = 1; i < shown.length; i++) {
    assert.ok(shown[i] >= shown[i - 1]);
    assert.ok(shown[i] - shown[i - 1] <= 1750);
  }
});

test("a place on a line, by time", () => {
  assert.deepEqual(placeAt([[0, 0, 0], [10, 0, 1000]], 250), [2.5, 0]);
  assert.deepEqual(placeAt([[0, 0, 0], [10, 0, 1000]], 5000), [10, 0]);
});

// A street 100 m long: sidewalks either side of a road, buildings beyond.
const ground = { west: 0, north: 40, cols: 120, rows: 40, kind: new Uint8Array(120 * 40) };
for (let r = 0; r < 40; r++) ground.kind.fill(r < 8 || r >= 32 ? KIND.building : r < 14 || r >= 26 ? KIND.sidewalk : KIND.road, r * 120, (r + 1) * 120);
const kindAt = ([x, y]) => ground.kind[Math.floor(40 - y) * 120 + Math.floor(x)];
const walk = (fixes) => {
  const s = createSnapper(ground);
  for (const f of fixes) s.add(f);
  return settle(ground, s.path());
};

test("GPS inside the buildings comes out on that side's sidewalk", () => {
  const line = walk(Array.from({ length: 11 }, (_, i) => ({ ts: i * 7000, x: 10 + i * 10, y: 37, accuracy: 14 })));
  for (const p of line) assert.equal(kindAt(p), KIND.sidewalk, `at ${p}`);
  assert.ok(line.every((p) => p[1] > 20));
});

test("one wild fix doesn't drag the trotter over the road", () => {
  const line = walk(Array.from({ length: 11 }, (_, i) => ({ ts: i * 7000, x: 10 + i * 10, y: i === 5 ? -60 : 29, accuracy: 14 })));
  assert.ok(line.every((p) => p[1] > 20));
});

test("the trotter keeps a metre from the buildings", () => {
  const line = walk(Array.from({ length: 11 }, (_, i) => ({ ts: i * 7000, x: 10 + i * 10, y: 33, accuracy: 14 })));
  assert.ok(line.slice(2, -2).every((p) => p[1] <= 31), `${Math.max(...line.map((p) => p[1]))}`); // the wall is at 32
});

test("a gap across a building is led round it, in time", () => {
  const cols = 60;
  const g = { west: 0, north: 60, cols, rows: 60, kind: new Uint8Array(cols * 60).fill(KIND.sidewalk) };
  for (let r = 20; r < 40; r++) for (let c = 20; c < 40; c++) g.kind[r * cols + c] = KIND.building;
  const line = [[10, 30, 0], [15, 30, 1000], [45, 30, 9000], [50, 30, 10_000]];
  const out = goRound(g, line);
  assert.deepEqual([out[0], out[1], out.at(-2), out.at(-1)], line);
  assert.ok(out.length > 4 && out.every((p, i) => !i || p[2] > out[i - 1][2]));
  for (let i = 1; i < out.length; i++)
    for (let f = 0; f <= 1; f += 0.01) {
      const [x, y] = [0, 1].map((k) => out[i - 1][k] + (out[i][k] - out[i - 1][k]) * f);
      assert.ok(!(x > 20 && x < 40 && y > 20 && y < 40), `${x} ${y}`);
    }
  assert.deepEqual(goRound(g, [[5, 5, 0], [50, 5, 1]]), [[5, 5, 0], [50, 5, 1]]);
});
