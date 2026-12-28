import assert from "node:assert/strict";
import { test } from "node:test";
import { positionAt } from "../src/visits.ts";

const T = Date.parse("2026-12-05T12:00:00Z");
const min = 60_000;

test("positionAt interpolates between the fixes around the tap", () => {
  const w = positionAt({ ts: T - min, lat: 40, lon: -74 }, { ts: T + min, lat: 40.002, lon: -73.998 }, T);
  assert.equal(w.kind, "at");
  if (w.kind === "at") {
    assert.ok(Math.abs(w.at.lat - 40.001) < 1e-9 && Math.abs(w.at.lon + 73.999) < 1e-9);
  }
});

test("positionAt: nothing after the tap yet, last fix recent: use it", () => {
  const w = positionAt({ ts: T - 30_000, lat: 40, lon: -74 }, undefined, T);
  assert.deepEqual(w, { kind: "at", at: { ts: T - 30_000, lat: 40, lon: -74 } });
});

test("positionAt: nothing after the tap yet, last fix old: pending", () => {
  assert.deepEqual(positionAt({ ts: T - 10 * min, lat: 40, lon: -74 }, undefined, T), { kind: "pending" });
  assert.deepEqual(positionAt(undefined, undefined, T), { kind: "pending" });
});

test("positionAt: a long gap with no fix near the tap: no position", () => {
  const w = positionAt({ ts: T - 15 * min, lat: 40, lon: -74 }, { ts: T + 15 * min, lat: 40, lon: -74 }, T);
  assert.deepEqual(w, { kind: "none" });
});

test("positionAt: a long gap, but a fix just after the tap: use it", () => {
  const w = positionAt({ ts: T - 30 * min, lat: 39, lon: -74 }, { ts: T + 60_000, lat: 40, lon: -74 }, T);
  assert.deepEqual(w, { kind: "at", at: { ts: T + 60_000, lat: 40, lon: -74 } });
});
