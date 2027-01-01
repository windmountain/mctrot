// Walks January 2 as planned, without drawing it: all of it where that's quick,
// and otherwise SHORTY to PIANO FACTORY. Needs what island.mjs and
// planned-walk.mjs bake.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { createIsland, onIsland } from "./island.js";
import { createMinimap, islandMap, MAP, onRim, streetPicture, turned } from "./minimap.js";
import { BUILD, createWorld, LOOK, WEATHER } from "./scene.js";
import { nextStop } from "./walk.js";

globalThis.ProgressEvent ??= class {};
const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const city = read("baked/island/city.json");
const island = createIsland(city, async (key) => read(`baked/island/${key}.json`));
const place = onIsland(island, read("baked/walks/2027-01-02.json"));
const { walk } = place;
const glb = readFileSync(new URL("./trotter.glb", import.meta.url));
const model = () => new GLTFLoader().parseAsync(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.length), "");

// The stretch, with everything near it loaded.
const [a, b] = ["SHORTY", "PIANO FACTORY"].map((name) => walk.stops.findIndex((v) => v.name === name));
const stops = walk.stops.slice(a, b + 1);
const FROM = stops[0].arrive - 100_000;
const TO = stops.at(-1).depart;
for (let ms = FROM; ms <= TO; ms += 60_000) {
  const { x, n } = walk.at(ms);
  for (let k = 0; k < 40 && !island.update(x, n, 1e9); k++) await new Promise((r) => setTimeout(r));
}

const CELL = 50;
const blocks = new Map(); // the buildings near each square of ground
for (const [, , ...rings] of city.buildings) {
  const shape = rings.map((r) => {
    let [x, n] = [0, 0];
    return Array.from({ length: r.length / 2 }, (_, i) => [(x += r[2 * i]) / 100, (n += r[2 * i + 1]) / 100]);
  });
  const [xs, ns] = [0, 1].map((k) => shape[0].map((p) => Math.floor(p[k] / CELL)));
  for (let i = Math.min(...xs); i <= Math.max(...xs); i++)
    for (let j = Math.min(...ns); j <= Math.max(...ns); j++) {
      const key = `${i}_${j}`;
      if (!blocks.has(key)) blocks.set(key, []);
      blocks.get(key).push(shape);
    }
}
const inside = (x, n) =>
  (blocks.get(`${Math.floor(x / CELL)}_${Math.floor(n / CELL)}`) ?? []).some((shape) => {
    let odd = false; // over all its rings, so a courtyard is outside
    for (const r of shape)
      for (let i = 0, j = r.length - 1; i < r.length; j = i++)
        if (r[i][1] > n !== r[j][1] > n && x < r[i][0] + ((n - r[i][1]) / (r[j][1] - r[i][1])) * (r[j][0] - r[i][0])) odd = !odd;
    return odd;
  });

test("neither walk goes through a building, all day", () => {
  for (const day of ["2027-01-02", "2026-11-21"]) {
    const { path } = onIsland(island, read(`baked/walks/${day}.json`)).walk;
    const bad = [];
    for (let i = 1; i < path.length; i++) {
      const [p, q] = [path[i - 1], path[i]];
      const n = Math.ceil((q[3] - p[3]) / 0.2);
      let through = 0;
      for (let k = 0; k <= n; k++) if (inside(p[0] + ((q[0] - p[0]) * k) / n, p[1] + ((q[1] - p[1]) * k) / n)) through += 0.2;
      if (through > 0.3) bad.push(`${day}: ${through.toFixed(1)} m at ${Math.round(q[3])} m`); // less is the grid's roundness
    }
    assert.deepEqual(bad, []);
  }
});

test("the plan is all 46 McDonald's, in order, with the route's times", () => {
  const gpx = readFileSync(new URL("../recorder/route-plan.gpx", import.meta.url), "utf8");
  const planned = [...gpx.matchAll(/<mctrot:mcdId>(\d+)<.*?<mctrot:arrive>([^<]+)<.*?<mctrot:depart>([^<]+)</g)].map((m) => [m[1], Date.parse(m[2]), Date.parse(m[3])]);
  assert.equal(new Set(planned.map((p) => p[0])).size, 46);
  assert.deepEqual(walk.stops.map((v) => [v.id, v.arrive, v.depart]), planned);
});

test("the trotter keeps to a person's pace, all day, on the sidewalk", () => {
  const paces = [];
  let last = null;
  for (let ms = walk.start; ms <= walk.end; ms += 1000) {
    const w = walk.at(ms);
    assert.ok([w.x, w.n, w.h, w.stride, ...w.dir].every(Number.isFinite), new Date(ms).toISOString());
    if (last) {
      assert.ok(w.stride >= last.stride - 1e-6);
      if (!w.stop && !last.stop) paces.push(w.stride - last.stride);
    }
    last = w;
  }
  paces.sort((x, y) => x - y);
  const q = (f) => paces[Math.floor(f * (paces.length - 1))];
  console.log(`  pace, m/s: ${[0.01, 0.5, 0.99, 1].map((f) => q(f).toFixed(1)).join(" / ")}`);
  assert.ok(q(0.01) > 1 && q(1) < 3);
  const { line } = read("baked/walks/2027-01-02.json");
  assert.ok(line.filter((p) => p[3]).length / line.length > 0.8);
});

test("the minimap shows the planned way ahead and behind, but only where a real walk has been", () => {
  const drawn = (w, ms) => {
    const at = [];
    const add = (x, y) => at.push([x, y]);
    const g = { beginPath() {}, stroke() {}, moveTo: add, lineTo: add };
    const spot = w.at(ms);
    islandMap({ paintStreets() {} }, w).paint(g, spot);
    const near = (s) => at.some(([x, y]) => {
      const p = w.path.reduce((m, q) => (Math.abs(q[3] - s) < Math.abs(m[3] - s) ? q : m));
      return Math.hypot(p[0] - spot.x - x, spot.n - p[1] - y) < 1e-6;
    });
    return { behind: near(spot.s - 100), ahead: near(spot.s + 100), points: at.length };
  };
  const ms = stops[1].depart + 60_000;
  const plan = drawn(walk, ms);
  assert.ok(plan.behind && plan.ahead);
  assert.ok(plan.points < 5000, `${plan.points} points a frame`);
  const real = drawn({ ...walk, planned: false }, ms);
  assert.ok(real.behind && !real.ahead);
  // From the very start.
  assert.ok(drawn(walk, walk.start).ahead);
});

test("the ground under the walk has no cliffs", async () => {
  const { path } = walk;
  for (let i = 1; i < path.length; i++) {
    // A curb, or a steep hill: 1 in 5 over a point or two.
    const step = path[i][3] - path[i - 1][3];
    assert.ok(Math.abs(path[i][2] - path[i - 1][2]) < 0.1 + 0.2 * Math.max(1, step), `at ${path[i][3]} m`);
  }
});

test("the trotter is at each door on time", async () => {
  for (const stop of walk.stops) {
    const w = walk.at(stop.arrive);
    assert.ok(Math.hypot(w.x - stop.door[0], w.n - stop.door[1]) < 0.6, stop.name);
  }
});

test("the camera follows the trotter, outdoors, for the whole walk", async () => {
  const world = createWorld(place, await model());
  let indoors = 0;
  let frames = 0;
  let pinched = 0;
  for (let ms = FROM, k = 0; ms < TO; ms += 100, k++) {
    const w = world.update(ms, 0.1, k / 10);
    const p = world.camera.position;
    assert.ok([p.x, p.y, p.z, ...world.camera.quaternion.toArray()].every(Number.isFinite), `frame ${k}`);
    const gap = Math.hypot(p.x - w.x, p.z + w.n);
    assert.ok(gap < (w.stop ? 52 : 8), `${gap} m away at frame ${k}`);
    frames++;
    if (!w.stop && gap < 1.5) pinched++;
    if (k % 5 === 0 && inside(p.x, -p.z)) indoors++;
  }
  console.log(`  ${frames} frames, ${indoors} in a wall, ${pinched} squeezed up close`);
  assert.equal(indoors, 0);
  assert.ok(pinched / frames < 0.05);
});

test("the trotter only ever steps forward, through doors too", async () => {
  let last = -1;
  for (let ms = walk.start; ms <= walk.end; ms += 100) {
    const { stride } = walk.at(ms);
    assert.ok(stride >= last - 1e-6 && stride - last < 3, `${last} to ${stride}`);
    last = stride;
  }
});

for (const [gait, jogging] of [["walking", 0], ["jogging", 0.55], ["running", 1]])
  test(`${gait}, the trotter is person-sized, on the ground, and the feet don't slide`, async () => {
    const { trotter } = createWorld(place, await model());
    let mesh;
    trotter.traverse((o) => o.isSkinnedMesh && (mesh = o));
    const count = mesh.geometry.attributes.position.count;
    const STEP = 0.02;
    const slides = []; // of whatever point touches the ground, per metre walked
    let before = null;
    let lowest = Infinity;
    let tallest = 0;
    for (let stride = 0; stride < 7; stride += STEP) {
      trotter.position.set(0, 0, stride); // it faces +z
      trotter.userData.pose(stride, jogging);
      trotter.updateMatrixWorld(true);
      mesh.skeleton.update();
      const now = Array.from({ length: count }, (_, k) => mesh.getVertexPosition(k, new THREE.Vector3()).applyMatrix4(mesh.matrixWorld));
      const touching = now.reduce((a, p, k) => (p.y < now[a].y ? k : a), 0);
      const low = now[touching].y;
      assert.ok(low > -0.005 && low < (jogging ? 0.12 : 0.03), `lowest point at ${low}`); // a run has both feet up at times
      lowest = Math.min(lowest, low);
      tallest = Math.max(tallest, Math.max(...now.map((p) => p.y)) - low);
      if (before && low < 0.02) slides.push(Math.abs(now[touching].z - before[touching].z) / STEP);
      before = now;
    }
    slides.sort((a, b) => a - b);
    const [typical, worst] = [0.5, 0.9].map((q) => slides[Math.floor(slides.length * q)]);
    console.log(`  ${gait}: ${tallest.toFixed(2)} m tall; what touches the ground slides ${(100 * typical).toFixed(0)}% as fast as the body, ${(100 * worst).toFixed(0)}% at the 90th percentile`);
    assert.ok(lowest < 0.02);
    assert.ok(Math.abs(tallest - 1.8) < 0.12);
    assert.ok(typical < 0.2);
  });

test("the trotter walks at the planned pace, and jogs when played faster", async () => {
  const world = createWorld(place, await model());
  const leg = { from: stops[0].depart };
  const after = (speed) => {
    world.jump(leg.from + 60_000);
    for (let k = 0; k < 120; k++) world.update(leg.from + 60_000 + k * 16 * speed, 0.016, 0);
    return world.jogging;
  };
  assert.ok(after(1) < 0.01);
  const jog = after(1.75);
  assert.ok(jog > 0.4 && jog < 0.7, `${jog}`);
  assert.ok(after(4) > 0.95);
  world.update(leg.from + 60_000 + 119 * 16 * 1.75, 0.016, 0); // paused mid-stride: no change
  assert.ok(world.jogging > 0.95);
  assert.ok(after(1) < 0.05);
});

test("the trotter's height and weight can be changed", async () => {
  const world = createWorld(place, await model());
  let mesh;
  world.trotter.traverse((o) => o.isSkinnedMesh && (mesh = o));
  const v = new THREE.Vector3();
  // Height, the width of the belly, and the lowest point, in metres.
  const measure = () => {
    world.trotter.updateMatrixWorld(true);
    mesh.skeleton.update();
    const all = [];
    const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
    for (let k = 0; k < position.count; k++) {
      mesh.getVertexPosition(k, v).applyMatrix4(mesh.matrixWorld);
      assert.ok(Number.isFinite(v.x + v.y + v.z));
      let belly = 0;
      for (let c = 0; c < 4; c++) if (/^(Hips|Spine1?)$/.test(mesh.skeleton.bones[skinIndex.getComponent(k, c)].name)) belly += skinWeight.getComponent(k, c);
      all.push([v.x, v.y, belly]);
    }
    const ys = all.map((p) => p[1]);
    const xs = all.filter((p) => p[2] > 0.7).map((p) => p[0]);
    return { tall: Math.max(...ys) - Math.min(...ys), wide: Math.max(...xs) - Math.min(...xs), low: Math.min(...ys) };
  };
  const usual = measure();
  const row = [];
  let last = 0;
  for (const weight of [45, 60, 75, 100, 140, 180]) {
    world.build = { weight };
    const m = measure();
    row.push(`${weight} kg ${m.wide.toFixed(2)} m`);
    assert.ok(m.wide > last, `${weight} kg is no wider`);
    assert.ok(Math.abs(m.tall - usual.tall) < 0.06 && Math.abs(m.low - usual.low) < 0.03);
    last = m.wide;
  }
  console.log(`  belly: ${row.join(", ")}`);
  world.build = BUILD;
  assert.ok(Math.abs(measure().wide - usual.wide) < 1e-3);
  world.build = { height: 1.5 };
  assert.ok(Math.abs(measure().tall / usual.tall - 1.5 / 1.8) < 0.03);
  assert.ok(Math.abs(world.build.weight - BUILD.weight) < 1e-9);
});

test("first person sees from the trotter's eyes, looks the way it walks, and stays outdoors", async () => {
  const world = createWorld(place, await model());
  let mesh;
  world.trotter.traverse((o) => o.isSkinnedMesh && (mesh = o));
  world.firstPerson = true;
  assert.ok(!mesh.material.colorWrite && mesh.castShadow && mesh.visible); // unseen, but with a shadow
  const ahead = new THREE.Vector3();
  let along = 0;
  let all = 0;
  for (let ms = FROM, k = 0; ms < TO; ms += 100, k++) {
    const w = world.update(ms, 0.1, 0);
    const p = world.camera.position;
    assert.ok(p.y - w.h > 1.5 && p.y - w.h < 1.8, `eyes at ${p.y - w.h} m`);
    if (k % 5 === 0) assert.ok(!inside(p.x, -p.z), `in a wall at frame ${k}`);
    if (w.stop) continue;
    assert.ok(Math.hypot(p.x - w.x, p.z + w.n) < 0.2);
    world.camera.getWorldDirection(ahead);
    all++;
    if (ahead.x * w.dir[0] - ahead.z * w.dir[1] > 0.7) along++;
  }
  assert.ok(along / all > 0.95, `${along} of ${all}`);
  world.drag(0, -1.2); // look up at the towers
  world.update(FROM, 0.016, 0);
  assert.ok(world.camera.getWorldDirection(ahead).y > 0.8);
  world.firstPerson = false;
  assert.ok(mesh.material.colorWrite);
});

test("the model brings no lights or cameras of its own", async () => {
  (await model()).scene.traverse((o) => assert.ok(!o.isLight && !o.isCamera, o.name));
});

test("the minimap's up is uptown, or whichever way it's told; what's off it waits on the rim", async () => {
  const close = (a, b) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-9, `${a} is not ${b}`));
  close(turned(0, 10, 0), [0, -10]); // facing north, north is up
  close(turned(10, 0, Math.PI / 2), [0, -10]); // facing east, east is up
  close(turned(0, 10, Math.PI / 2), [-10, 0]); // and north is to the left
  close(onRim([30, 40], [10, 20]), [10, 40 / 3]); // off the side
  close(onRim([10, -40], [10, 20]), [5, -20]); // off the top
  close(onRim([3, 14], [10, 20]), [3, 14]);
});

test("the minimap's dot is the store the trotter is in, or the next one", async () => {
  const at = (ms) => nextStop(walk, walk.at(ms))?.name;
  assert.equal(at(walk.start), walk.stops[0].name);
  walk.stops.forEach((stop, i) => {
    assert.equal(at((stop.arrive + stop.depart) / 2), stop.name);
    if (walk.stops[i + 1]) assert.equal(at(stop.depart + 1000), walk.stops[i + 1].name);
  });
});

test("the buildings take a picked colour, and give it back", async () => {
  const world = createWorld(place, await model());
  assert.match(world.buildingColor, /^#([0-9a-f]{2})\1\1$/); // gray to begin with
  world.buildingColor = "#3a5f7d";
  assert.equal(world.buildingColor, "#3a5f7d");
});

test("moving the time of day brightens the sky within half a second, and back", async () => {
  const world = createWorld(place, await model());
  const light = () => world.scene.children.find((o) => o.isHemisphereLight).color.g;
  const start = FROM;
  const run = () => {
    for (let k = 0; k < 30; k++) world.update(start + k * 16, 0.016, 0);
    return light();
  };
  world.jump(start);
  const dark = run();
  world.later = 6 * 3_600_000;
  assert.ok(run() > 10 * dark);
  world.later = 0;
  assert.ok(Math.abs(run() - dark) < 1e-3);
  world.setWeather("snow");
  assert.notEqual(run(), dark);
});

test("the sun is out on a clear day, and only then", async () => {
  const world = createWorld(place, await model());
  const start = FROM;
  const at = (hours, weather) => {
    world.setWeather(weather);
    world.later = hours * 3_600_000;
    world.jump(start);
    return world.sun.intensity;
  };
  const noon = at(6, "clear");
  assert.ok(noon > 2);
  // Near noon it's in the south, and low: this is January.
  const compass = () => ((Math.atan2(world.sun.position.x, -world.sun.position.z) * 180) / Math.PI + place.turn + 360) % 360;
  const { y } = world.sun.position;
  assert.ok(Math.abs(compass() - 180) < 12 && y > 0.4 && y < 0.5, `${compass()} ${y}`);
  assert.ok(at(3, "clear") > 0 && compass() > 100 && compass() < 150); // morning: south-east
  assert.ok(at(9, "clear") > 0 && compass() > 200 && compass() < 250); // afternoon: south-west
  assert.equal(at(0, "clear"), 0); // before dawn
  assert.equal(at(12, "clear"), 0); // evening
  assert.equal(at(6, "rain"), 0);
  assert.equal(at(6, "snow"), 0);
  assert.ok(at(6, "cloudy") < noon / 5);
});

test("the trotter is always in the sharp part of the shadows", async () => {
  const world = createWorld(place, await model(), { later: 4 * 3_600_000 });
  world.camera.aspect = 16 / 9;
  world.camera.updateProjectionMatrix();
  const { shadow } = world.sun;
  for (let ms = FROM; ms < TO; ms += 5000) {
    const w = world.update(ms, 5, 0); // 5 s on, so the camera keeps up
    world.scene.updateMatrixWorld();
    world.camera.updateMatrixWorld();
    shadow.updateMatrices(world.sun, world.camera);
    const p = new THREE.Vector3(w.x, w.h + 1, -w.n).applyMatrix4(shadow.getMatrix(0));
    assert.ok(p.x > 0 && p.x < 0.5 && p.y > 0 && p.y < 1 && p.z > 0 && p.z < 1, `${p.toArray()}`); // its half of the map
  }
  const texels = [0, 1].map((i) => (100 * (shadow.getCamera(i).right - shadow.getCamera(i).left)) / shadow.mapSize.x);
  console.log(`  shadow detail: ${texels.map((v) => v.toFixed(0)).join(" cm near, ")} cm far`);
  assert.ok(texels[0] < 7 && texels[1] < 100);
});

test("the light tells one side of a building from the other, before dawn and by day", async () => {
  for (const later of [0, 60 * 60_000, 4 * 3_600_000]) {
    const world = createWorld(place, await model(), { later });
    world.jump(FROM);
    const lights = world.scene.children.filter((o) => o.isDirectionalLight).map((l) => l.intensity * (l.color.r + l.color.g + l.color.b));
    console.log(`  ${later / 60_000} minutes later: E N W S ${lights.map((v) => v.toFixed(2)).join(" ")}`);
    assert.ok(Math.max(...lights) > 1.3 * Math.min(...lights));
  }
});

test("every weather runs, and the picture has light in it", async () => {
  for (const weather of Object.keys(WEATHER)) {
    const world = createWorld(place, await model(), { weather });
    for (const at of [0, 0.5, 1]) {
      const ms = FROM + at * (TO - FROM);
      world.jump(ms);
      world.update(ms, 0, 1);
      const [zenith, east, west] = [[7, 0], [2, 8], [2, 24]].map(([r, a]) => {
        const array = world.scene.children.find((o) => o.renderOrder === -1).geometry.attributes.color.array;
        return [...array.slice((r * 33 + a) * 3, (r * 33 + a) * 3 + 3)];
      });
      const srgb = (v) => Math.round(255 * Math.min(1, v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
      const show = (v) => `rgb(${v.map(srgb).join(" ")})`;
      const wall = (side, share) => zenith.map((z, i) => LOOK.wall * ((LOOK.skyLight * z * 1.25) / 2 + LOOK.floor + LOOK.sideLight * side[i] * 0.93 * share));
      assert.ok(zenith.every((v) => v >= 0 && v <= 1) && Math.max(...zenith) > 0, weather);
      console.log(`  ${weather} ${new Date(ms).toLocaleTimeString("en-US", { timeZone: "America/New_York" })} zenith ${show(zenith)} east ${show(east)} west ${show(west)} walls ${show(wall(east, LOOK.sides[90]))} / ${show(wall(west, LOOK.sides[270]))}`);
    }
  }
});

test("looking around doesn't turn the map's arrow, in first person or not", async () => {
  const world = createWorld(place, await model());
  const between = stops.slice(0, -1).map((s, i) => [s.depart, stops[i + 1].arrive]).sort((p, q) => q[1] - q[0] - (p[1] - p[0]))[0];
  const street = (between[0] + between[1]) / 2;
  const inside = (stops[1].arrive + stops[1].depart) / 2;
  for (const first of [false, true])
    for (const [ms, parked] of [[street, false], [inside, false], [inside, true]]) {
      if (first && parked) continue;
      world.firstPerson = first;
      world.jump(ms);
      world.parked = parked;
      for (let i = 0; i < 80; i++) world.update(ms, 0.05, 0);
      const [arrow, view] = [world.facing, world.view];
      world.drag(1, 0);
      world.update(ms, 0.05, 0);
      assert.ok(Math.abs(world.view - view) > 0.5, "the view did turn");
      assert.ok(Math.abs(world.facing - arrow) < 0.01, `${first} ${parked}`);
    }
});

test("while the trotter's in a McDonald's, the camera walks across the street and back to meet them", async () => {
  const world = createWorld(place, await model());
  const says = [];
  for (const stop of stops) {
    world.jump(stop.arrive - 10_000);
    const [nx, nn] = stop.normal;
    let last = null;
    let [far, fastest, waited, turned, off] = [0, 0, 0, 0, 0];
    const look = new THREE.Vector3();
    const was = new THREE.Vector3();
    for (let ms = stop.arrive - 10_000; ms < stop.depart + 8000; ms += 50) {
      const w = world.update(ms, 0.05, ms / 1000);
      const p = world.camera.position.clone();
      world.camera.getWorldDirection(look);
      if (last) {
        const v = p.distanceTo(last) / 0.05;
        // Nothing jumps, in or out or between.
        if (ms > stop.arrive) assert.ok(v < 7, `${stop.name}: ${v.toFixed(1)} m/s at ${(ms - stop.arrive) / 1000} s`);
        if (ms > stop.arrive) turned = Math.max(turned, look.angleTo(was) / 0.05);
        if (w.stop) fastest = Math.max(fastest, v);
      }
      if (w.stop) {
        const [dx, dn] = [p.x - stop.door[0], -p.z - stop.door[1]];
        const out = dx * nx + dn * nn;
        far = Math.max(far, out);
        if (world.idleUntil(ms) !== null) {
          waited += 0.05;
          assert.ok(p.distanceTo(last) < 0.02);
          off = Math.max(off, Math.abs(dx * nn - dn * nx), Math.acos(Math.min(1, -(look.x * nx - look.z * nn) / Math.hypot(look.x, look.z))));
          assert.ok(!inside(p.x, -p.z));
        }
      }
      last = p;
      was.copy(look);
    }
    // There when the trotter's off, and behind as usual soon after.
    const w = walk.at(stop.depart + 8000);
    assert.ok(Math.hypot(last.x - w.x, last.z + w.n) < 5.5, stop.name);
    says.push(`${stop.name} ${far.toFixed(0)} m`);
    assert.ok(far > 8 && far < 46, `${stop.name}: ${far} m`);
    assert.ok(island.pavedAt(stop.door[0] + nx * far, stop.door[1] + nn * far) === 1, `${stop.name}: not on a sidewalk`);
    assert.ok(fastest < 1.75, `${stop.name}: ${fastest} m/s`); // a walk
    assert.ok(waited > 60 && off < 0.05, `${stop.name}: waits ${waited} s, off by ${off}`);
    assert.ok(turned < 2.5, `${stop.name}: turns ${turned} rad/s`);
  }
  console.log(`  across the street: ${says.join(", ")}`);
});

test("at a quick stop the camera turns back in time, and can start part way through one", async () => {
  const [stop] = stops;
  for (const lasts of [6, 15, 30]) {
    const quick = { ...stop, depart: stop.arrive + lasts * 1000 };
    const at = (ms) => (ms >= quick.arrive && ms <= quick.depart ? { ...walk.at(stop.arrive), stop: quick } : walk.at(ms < quick.arrive ? ms : ms - quick.depart + stop.depart));
    const world = createWorld({ ...place, walk: { ...walk, at } }, await model());
    world.jump(quick.arrive - 3000);
    let last = null;
    for (let ms = quick.arrive - 3000; ms < quick.depart + 3000; ms += 50) {
      world.update(ms, 0.05, 0);
      const p = world.camera.position.clone();
      if (last && ms > quick.arrive) assert.ok(p.distanceTo(last) / 0.05 < 9, `${lasts} s stop: ${p.distanceTo(last) / 0.05} m/s, ${(ms - quick.arrive) / 1000} s in`);
      last = p;
    }
  }
  const world = createWorld(place, await model());
  world.jump(stop.arrive + 100_000);
  world.update(stop.arrive + 100_000, 0.05, 0);
  const [dx, dn] = [world.camera.position.x - stop.door[0], -world.camera.position.z - stop.door[1]];
  assert.ok(dx * stop.normal[0] + dn * stop.normal[1] > 8);
});

test("the minimap zooms out to the whole island, with the whole route on it", () => {
  const png = readFileSync(new URL("./baked/streets.png", import.meta.url));
  const image = { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
  const at = read("baked/streets.json");
  const pen = (log = {}) => new Proxy(log, { get: (_, k) => (k in log ? log[k] : () => {}), set: (_, k, v) => ((log[k] = v), true) });
  globalThis.document = { createElement: () => ({ getContext: () => pen() }) };
  globalThis.devicePixelRatio = 2;
  let tiles = 0;
  const map = islandMap({ paintStreets: () => tiles++ }, walk, streetPicture(image, at));
  assert.equal(MAP.zooms.length, 12);
  for (const ms of [walk.start, stops[1].arrive, walk.end])
    for (const across of MAP.zooms) {
      const spot = walk.at(ms);
      const [lines, pictures] = [[], []];
      const add = (x, y) => lines.push([x, y]);
      const g = pen({ lineTo: add, moveTo: add, drawImage: (...a) => pictures.push(a) });
      const before = tiles;
      createMinimap(map, { clientWidth: 200, clientHeight: 300, getContext: () => g })(spot, 0.5, across);
      assert.ok(lines.length < 6000, `${lines.length} points at ${across}`);
      assert.equal(tiles - before, across > 190 ? 0 : 1);
      assert.equal(pictures.length, across > 190 ? 1 : 0);
      if (!pictures.length) continue;
      const [, x, y, w, h] = pictures[0]; // where it belongs, whatever its size
      assert.ok(Math.abs(x + spot.x - at.west) < 1e-6 && Math.abs(spot.n - y - at.north) < 1e-6);
      assert.ok(Math.abs(w - image.width * at.cell) < 200 && Math.abs(h - image.height * at.cell) < 200);
    }
  // The last is tall enough, from the middle, for all of the shore.
  assert.ok(MAP.zooms.at(-1) * (300 / 2 - 9) / (200 / 2 - 9) > (image.height * at.cell) / 2 - 1100);
});

test("a McDonald's is a window and a sign, all yellow, and lights the pavement", async () => {
  const shop = island.group.getObjectByName("sign").parent;
  assert.deepEqual(shop.children.map((m) => [m.name, m.material.color.getHexString()]), [["window", "ffd100"], ["sign", "ffd100"]]);
  const [stop] = stops;
  const lit = [];
  island.update(...stop.door);
  island.group.updateMatrixWorld(true);
  island.group.traverse((o) => o.isPointLight && lit.push(o.getWorldPosition(new THREE.Vector3())));
  assert.equal(lit.length, 4); // the nearest two, each with its window and its sign
  assert.ok(lit.some((p) => Math.hypot(p.x - stop.door[0], p.z + stop.door[1]) < 2));
});

test("parked outside a McDonald's, the storefront is in view, and dragging goes round it", async () => {
  const world = createWorld(place, await model());
  world.camera.aspect = 1.6;
  world.camera.updateProjectionMatrix();
  for (const stop of stops) {
    const ms = (stop.arrive + stop.depart) / 2;
    world.jump(ms);
    world.parked = true;
    const seen = () => {
      world.update(ms, 0.1, 0);
      world.camera.updateMatrixWorld();
      const p = world.camera.position;
      assert.ok(!inside(p.x, -p.z), stop.name);
      const on = new THREE.Vector3(stop.at[0], walk.at(ms).h + 2, -stop.at[1]).project(world.camera);
      assert.ok(Math.abs(on.x) < 0.2 && Math.abs(on.y) < 0.5 && on.z < 1, `${stop.name}: ${on.x} ${on.y}`);
      return p.clone();
    };
    const from = seen();
    assert.ok(!world.trotter.visible);
    world.drag(-0.6, 0.2);
    const round = seen();
    assert.ok(round.distanceTo(from) > 3 && round.y > from.y + 1, stop.name);
    world.dolly(0.6);
    assert.ok(seen().distanceTo(new THREE.Vector3(stop.at[0], round.y, -stop.at[1])) < round.distanceTo(new THREE.Vector3(stop.at[0], round.y, -stop.at[1])));
  }
  world.jump(FROM);
  assert.ok(!world.parked);
});

test("the minimap has every McDonald's: done ones gray under the route, the rest red over it", () => {
  globalThis.devicePixelRatio = 2;
  const log = [];
  let circles = 0;
  const g = new Proxy({}, {
    get: (o, k) => ({ arc: () => circles++, beginPath: () => (circles = 0), fill: () => circles && log.push(o.fillStyle), stroke: () => o.strokeStyle === MAP.route && !circles && log.push("route") })[k] ?? (() => {}),
  });
  const draw = (ms, marks) => {
    log.length = 0;
    const map = islandMap({ paintStreets() {}, stores: island.stores }, walk, () => {}, marks);
    createMinimap(map, { clientWidth: 200, clientHeight: 300, getContext: () => g })(walk.at(ms), 0, 1e5);
    const route = log.indexOf("route");
    const count = (list, c) => list.filter((v) => v === c).length;
    return [count(log.slice(0, route), MAP.done), count(log.slice(route), MAP.store), count(log, MAP.done) + count(log, MAP.store)];
  };
  const all = island.stores.length;
  assert.deepEqual(draw(walk.start), [0, all, all]);
  assert.deepEqual(draw(walk.stops[1].arrive + 1000), [1, all - 1, all]); // the one they're in isn't done yet
  assert.deepEqual(draw(walk.end, () => ({ done: new Set([island.stores[3].id, island.stores[4].id]), next: island.stores[5].id })), [2, all - 2, all]);
});
