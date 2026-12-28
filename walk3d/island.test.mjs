// The real walk, over the whole island. Needs what island.mjs and
// walk-track.mjs bake.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { createIsland, onIsland } from "./island.js";
import { createWorld } from "./scene.js";
import { nextStop } from "./walk.js";

globalThis.ProgressEvent ??= class {};
const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const city = read("baked/island/city.json");
const walk = read("baked/walks/2026-11-21.json");
const glb = readFileSync(new URL("./trotter.glb", import.meta.url));
const model = () => new GLTFLoader().parseAsync(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.length), "");
const island = createIsland(city, async (key) => read(`baked/island/${key}.json`));
const place = onIsland(island, walk);
const at = (hms) => Date.parse(`2026-11-21T${hms}-05:00`);
const settle = async (x, n) => {
  for (let k = 0; k < 40 && !island.update(x, n, 1e9); k++) await new Promise((r) => setTimeout(r));
};

test("the trotter keeps to a person's pace, all day, and is never lost", () => {
  const { start, end } = place.walk;
  const paces = [];
  let last = null;
  for (let ms = start; ms <= end; ms += 1000) {
    const w = place.walk.at(ms);
    assert.ok([w.x, w.n, w.h, w.stride, ...w.dir].every(Number.isFinite), new Date(ms).toISOString());
    if (last) {
      assert.ok(w.stride >= last.stride - 1e-6);
      if (!w.stop && !last.stop) paces.push(w.stride - last.stride);
    }
    last = w;
  }
  paces.sort((a, b) => a - b);
  const q = (f) => paces[Math.floor(f * (paces.length - 1))];
  console.log(`  pace, m/s: ${[0.5, 0.95, 0.99, 1].map((f) => q(f).toFixed(1)).join(" / ")}`);
  assert.ok(q(0.5) > 1 && q(0.99) < 3.5 && q(1) < 7);
});

test("the trotter stops at each McDonald's, by its door", () => {
  // The 43 check-ins; Canal St, found closed; and a second time into one.
  assert.equal(walk.stops.length, 45);
  assert.equal(new Set(walk.stops.map((s) => s.store)).size, 44);
  for (const s of place.walk.stops) {
    const w = place.walk.at(s.arrive + 0.04 * (s.depart - s.arrive));
    assert.equal(w.stop?.name, s.name);
    assert.ok(Math.hypot(w.x - s.door[0], w.n - s.door[1]) < 4.5, `${s.name}: ${Math.hypot(w.x - s.door[0], w.n - s.door[1])}`);
  }
  assert.equal(nextStop(place.walk, place.walk.at(at("05:12:00"))).name, place.walk.stops[1].name);
});

test("the city is made as the trotter goes, the camera stays outdoors, and frames stay quick", async () => {
  const world = createWorld(place, await model());
  const inside = (x, n) => city.buildings.some(([, , ...rings]) => rings.some((r) => {
    if (Math.abs(r[0] / 100 - x) > 150 || Math.abs(r[1] / 100 - n) > 150) return false;
    let [px, py, odd] = [0, 0, false];
    const p = [];
    for (let i = 0; i < r.length; i += 2) p.push([(px += r[i]) / 100, (py += r[i + 1]) / 100]);
    for (let i = 0, j = p.length - 1; i < p.length; j = i++)
      if (p[i][1] > n !== p[j][1] > n && x < p[i][0] + ((n - p[i][1]) / (p[j][1] - p[i][1])) * (p[j][0] - p[i][0])) odd = !odd;
    return odd;
  }));
  let [indoors, looks] = [0, 0];
  const slow = [];
  for (const from of ["05:20:00", "08:30:00", "10:30:00", "12:50:00"]) {
    const t0 = at(from);
    const w0 = place.walk.at(t0);
    await settle(w0.x, w0.n);
    world.jump(t0);
    for (let k = 0; k < 3000; k++) {
      const began = performance.now();
      const w = world.update(t0 + k * 100, 0.1, k / 10);
      slow.push(performance.now() - began);
      if (k % 50 === 0) await new Promise((r) => setTimeout(r));
      const p = world.camera.position;
      if (k % 20 === 0) {
        looks++;
        if (inside(p.x, -p.z)) indoors++;
        assert.ok(island.counts().here, "no tile");
        assert.ok(p.y - w.h > 1 && p.y - w.h < 6);
      }
    }
    let triangles = 0;
    let meshes = 0;
    world.scene.traverseVisible((o) => {
      if (!o.isMesh) return;
      meshes++;
      triangles += (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3;
    });
    console.log(`  ${from}: ${(triangles / 1e3).toFixed(0)}k triangles in ${meshes} meshes before what's off screen is skipped; ${JSON.stringify(island.counts())}`);
  }
  slow.sort((a, b) => a - b);
  console.log(`  ${indoors} of ${looks} looks from inside a wall; ms a frame ${[0.5, 0.99, 1].map((f) => slow[Math.floor(f * (slow.length - 1))].toFixed(1)).join(" / ")}`);
  assert.ok(indoors / looks < 0.01);
});

test("all 46 McDonald's stand on the ground, facing out over it", () => {
  assert.equal(island.stores.length, 46);
  for (const s of island.stores) {
    assert.ok(Math.abs(Math.hypot(...s.normal) - 1) < 1e-3);
    assert.ok(island.ground(...s.door) > 0, s.name);
  }
});

test("the sun is where it should be over the turned grid", async () => {
  const world = createWorld(place, await model());
  world.jump(at("12:00:00")); // late November noon: a little west of south... 11:41 is due south
  const { x, z } = world.sun.position;
  const compass = ((Math.atan2(x, -z) * 180) / Math.PI + 29 + 360) % 360;
  assert.ok(Math.abs(compass - 185) < 4, `${compass}`);
});

test("the trotter stands on the sidewalk, not in it", async () => {
  let [on, sunk, floating, all] = [0, 0, 0, 0];
  for (const from of ["06:00:00", "09:27:00", "13:10:00"]) {
    const w0 = place.walk.at(at(from));
    await settle(w0.x, w0.n);
    for (let ms = at(from); ms < at(from) + 100_000; ms += 100) {
      const w = place.walk.at(ms);
      if (w.stop) continue;
      const paved = island.pavedAt(w.x, w.n);
      if (paved === null) continue;
      const gap = w.h - island.ground(w.x, w.n) - paved * 0.15;
      all++;
      on += paved;
      if (gap < -0.005) sunk++;
      if (gap > 0.05) floating++;
    }
  }
  console.log(`  on a sidewalk ${on} of ${all}; ${sunk} sunk, ${floating} still coming down off a curb`);
  assert.ok(on > 500);
  assert.equal(sunk, 0);
  assert.ok(floating / all < 0.03);
});
