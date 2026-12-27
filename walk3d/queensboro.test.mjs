// The Queensboro Bridge. Needs what island.mjs,
// planned-walk.mjs and queensboro.mjs bake.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as THREE from "three";
import { createIsland, onIsland } from "./island.js";
import { buildBridge, deckHeight } from "./queensboro.js";

const BRIDGE = [1850, -2790]; // where the walk goes under it
const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const island = createIsland(read("baked/island/city.json"), async (key) => read(`baked/island/${key}.json`));
const place = onIsland(island, read("baked/walks/2027-01-02.json"));
const { walk } = place;
for (let k = 0; k < 40 && !island.update(...BRIDGE, 1e9); k++) await new Promise((r) => setTimeout(r));
const bridge = buildBridge(read("baked/queensboro.json"), island.ground);
island.group.add(bridge);
const near = walk.path.filter(([x, n]) => Math.hypot(x - BRIDGE[0], n - BRIDGE[1]) < 220);

test("the trotter walks under it: nothing in the way, and room overhead", () => {
  const ray = new THREE.Raycaster();
  let [lowest, under] = [Infinity, 0];
  for (let i = 1; i < near.length; i++) {
    const [p, q] = [near[i - 1], near[i]];
    const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (d < 0.01 || d > 20) continue;
    ray.far = d;
    for (const up of [0.4, 1.6]) {
      ray.set(new THREE.Vector3(p[0], p[2] + up, -p[1]), new THREE.Vector3((q[0] - p[0]) / d, 0, -(q[1] - p[1]) / d));
      assert.deepEqual(ray.intersectObject(bridge).map((h) => h.point.toArray()), []);
    }
    ray.far = 200;
    ray.set(new THREE.Vector3(p[0], p[2] + 0.1, -p[1]), new THREE.Vector3(0, 1, 0));
    const [over] = ray.intersectObject(bridge);
    if (over) lowest = Math.min(lowest, over.distance), under++;
  }
  console.log(`  ${under} steps under it, ${lowest.toFixed(1)} m of room at least`);
  assert.ok(under > 5 && lowest > 5);
});

test("the roadway goes all the way over, at the city's heights", () => {
  bridge.geometry.computeBoundingBox();
  const { min, max } = bridge.geometry.boundingBox;
  assert.ok(bridge.geometry.attributes.position.array.every(Number.isFinite));
  assert.ok(min.x < 1780 && max.x > 3400 && max.y < 55);
  for (let x = 1980; x < 3400; x += 40) {
    const ray = new THREE.Raycaster(new THREE.Vector3(x, 300, 2790 + (x - 2100) * 0.0145 - 4), new THREE.Vector3(0, -1, 0));
    const [hit] = ray.intersectObject(bridge);
    assert.ok(hit && Math.abs(hit.point.y - deckHeight("upper", x)) < 1.5, `${x}: ${hit?.point.y}`);
  }
});
