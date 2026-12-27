// The Queensboro Bridge. Needs what island.mjs,
// planned-walk.mjs and queensboro.mjs bake.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { createIsland, onIsland } from "./island.js";
import { createWorld } from "./scene.js";
import { BRIDGE, buildBridge, deckHeight, helicopter, RIVER, wayThere } from "./queensboro.js";

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const island = createIsland(read("baked/island/city.json"), async (key) => read(`baked/island/${key}.json`));
const place = onIsland(island, read("baked/walks/2027-01-02.json"));
const { walk } = place;
const ms = wayThere(walk);
for (let k = 0; k < 40 && !island.update(...BRIDGE, 1e9); k++) await new Promise((r) => setTimeout(r));
const bridge = buildBridge(read("baked/queensboro.json"), island.ground);
island.group.add(bridge);
const near = walk.path.filter(([x, n]) => Math.hypot(x - BRIDGE[0], n - BRIDGE[1]) < 220);

test("the button stops short of the bridge, on the way there", () => {
  const w = walk.at(ms);
  assert.ok(!w.stop && Math.abs(w.x - BRIDGE[0]) < 15 && w.n > BRIDGE[1] + 40 && w.n < BRIDGE[1] + 90, `${w.x} ${w.n}`);
  assert.ok(w.dir[1] < -0.9); // walking toward it
  assert.equal(wayThere(onIsland(island, read("baked/walks/2026-11-21.json")).walk), null);
});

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

test("the river view has the roadway across it, with nothing in front", async () => {
  globalThis.ProgressEvent ??= class {};
  const glb = readFileSync(new URL("./trotter.glb", import.meta.url));
  const world = createWorld(place, await new GLTFLoader().parseAsync(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.length), ""));
  world.camera.aspect = 1.6;
  world.camera.updateProjectionMatrix();
  world.jump(ms);
  world.perch = RIVER;
  for (let k = 0; k < 60; k++) world.update(ms, 0.1, 0), await new Promise((r) => setTimeout(r));
  world.camera.updateMatrixWorld();
  world.scene.updateMatrixWorld();
  const solid = island.group.children.filter((m) => m.isMesh && m.visible && /bridge|skyline|buildings/.test(m.name));
  for (const [x, n] of [[2150, -2799], [2300, -2801], [2450, -2804]]) {
    const top = new THREE.Vector3(x, deckHeight("upper", x) - 0.5, -n);
    const on = top.clone().project(world.camera);
    assert.ok(Math.abs(on.x) < 0.95 && Math.abs(on.y) < 0.95 && on.z < 1, `${x}: ${on.x} ${on.y}`);
    const ray = new THREE.Raycaster(world.camera.position, top.clone().sub(world.camera.position).normalize());
    assert.equal(ray.intersectObjects(solid, false)[0]?.object.name, "bridge");
  }
  world.jump(ms); // back behind the trotter
  const w = world.update(ms, 0, 0);
  assert.ok(Math.hypot(world.camera.position.x - w.x, world.camera.position.z + w.n) < 6);
});

test("the helicopter goes round, with the bridge in view, roofs below, and nothing to hit", async () => {
  const glb = readFileSync(new URL("./trotter.glb", import.meta.url));
  const world = createWorld(place, await new GLTFLoader().parseAsync(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.length), ""));
  world.jump(ms);
  world.perch = helicopter();
  const from = performance.now();
  world.update(ms, 0.1, 5);
  console.log(`  ${Math.round(performance.now() - from)} ms to make the city from above`);
  const above = island.group.children.find((m) => m.name === "from above");
  const [walls, tops] = above.children;
  assert.ok(above.visible && walls.geometry.attributes.position.count > 1e5);
  const up = tops.geometry.attributes.normal;
  let down = 0;
  for (let i = 1; i < up.array.length; i += 3) if (up.array[i] < 0) down++;
  assert.equal(down, 0);
  world.scene.updateMatrixWorld();
  const tallest = tops.geometry.attributes.position;
  const eyes = [];
  for (let t = 5; t < 105; t += 5) {
    world.update(ms, 0.1, t);
    const { x, y, z } = world.camera.position;
    eyes.push([x, z]);
    assert.ok(y > 220 && y < 240);
    for (let i = 0; i < tallest.count; i += 3)
      if (tallest.getY(i) > y - 40) assert.ok(Math.hypot(tallest.getX(i) + above.children[1].position.x - x, tallest.getZ(i) + above.children[1].position.z - z) > 60);
    world.camera.updateMatrixWorld();
    const on = new THREE.Vector3(2290, 55, 2795).project(world.camera);
    assert.ok(Math.abs(on.x) < 0.05 && Math.abs(on.y) < 0.05 && on.z < 1, `${t}: ${on.x} ${on.y}`);
  }
  assert.ok(Math.max(...eyes.map((e) => e[0])) - Math.min(...eyes.map((e) => e[0])) > 850);
  world.jump(ms); // back on the street
  world.update(ms, 0, 200);
  assert.ok(!above.visible && island.group.children.some((m) => m.name === "buildings" && m.visible));
  const still = helicopter(true);
  assert.deepEqual(still(3), still(50));
});
