// Walks the whole slice without drawing it. Run bake.mjs first.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { onRim, turned } from "./minimap.js";
import { BUILD, createWorld, LOOK, stretch, WEATHER } from "./scene.js";
import { nextStop, walkerAt } from "./walk.js";

const slice = JSON.parse(readFileSync(new URL("./baked/slice.json", import.meta.url), "utf8"));
const glb = readFileSync(new URL("./trotter.glb", import.meta.url));
const model = () => new GLTFLoader().parseAsync(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.length), "");
const inside = (x, n) =>
  slice.buildings.some(({ rings }) =>
    rings.some((r) => {
      let odd = false;
      for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2)
        if (r[i + 1] > n !== r[j + 1] > n && x < r[i] + ((n - r[i + 1]) / (r[j + 1] - r[i + 1])) * (r[j] - r[i])) odd = !odd;
      return odd;
    }),
  );

test("the walk never goes through a building", async () => {
  const bad = slice.path.filter(([x, n]) => inside(x, n));
  assert.deepEqual(bad, []);
});

test("the ground under the walk has no cliffs", async () => {
  for (let i = 1; i < slice.path.length; i++) assert.ok(Math.abs(slice.path[i][2] - slice.path[i - 1][2]) < 0.3, `at ${i} m`);
});

test("the trotter is at each door on time", async () => {
  const { table } = createWorld(stretch(slice), await model());
  for (const stop of slice.stops) {
    const w = walkerAt(slice, table, stop.arrive);
    assert.ok(Math.hypot(w.x - stop.door[0], w.n - stop.door[1]) < 0.6, stop.name);
  }
});

test("the camera follows the trotter, outdoors, for the whole walk", async () => {
  const world = createWorld(stretch(slice), await model());
  let indoors = 0;
  let frames = 0;
  let pinched = 0;
  for (let ms = world.table.start, k = 0; ms < world.table.end; ms += 100, k++) {
    const w = world.update(ms, 0.1, k / 10);
    const p = world.camera.position;
    assert.ok([p.x, p.y, p.z, ...world.camera.quaternion.toArray()].every(Number.isFinite), `frame ${k}`);
    const gap = Math.hypot(p.x - w.x, p.z + w.n);
    assert.ok(gap < 8, `${gap} m away at frame ${k}`);
    frames++;
    if (!w.stop && gap < 1.5) pinched++;
    if (k % 5 === 0 && inside(p.x, -p.z)) indoors++;
  }
  console.log(`  ${frames} frames, ${indoors} in a wall, ${pinched} squeezed up close`);
  assert.equal(indoors, 0);
  assert.ok(pinched / frames < 0.05);
});

test("the trotter only ever steps forward, through doors too", async () => {
  const { table } = createWorld(stretch(slice), await model());
  let last = -1;
  for (let ms = table.start; ms <= table.end; ms += 100) {
    const { stride } = walkerAt(slice, table, ms);
    assert.ok(stride >= last - 1e-6 && stride - last < 3, `${last} to ${stride}`);
    last = stride;
  }
});

for (const [gait, jogging] of [["walking", 0], ["jogging", 0.55], ["running", 1]])
  test(`${gait}, the trotter is person-sized, on the ground, and the feet don't slide`, async () => {
    const { trotter } = createWorld(stretch(slice), await model());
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
  const world = createWorld(stretch(slice), await model());
  const leg = world.table.legs.find((l) => l.from >= slice.stops[0].depart && !l.stop);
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
  const world = createWorld(stretch(slice), await model());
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
  const world = createWorld(stretch(slice), await model());
  let mesh;
  world.trotter.traverse((o) => o.isSkinnedMesh && (mesh = o));
  world.firstPerson = true;
  assert.ok(!mesh.material.colorWrite && mesh.castShadow && mesh.visible); // unseen, but with a shadow
  const ahead = new THREE.Vector3();
  let along = 0;
  let all = 0;
  for (let ms = world.table.start, k = 0; ms < world.table.end; ms += 100, k++) {
    const w = world.update(ms, 0.1, 0);
    const p = world.camera.position;
    assert.ok(p.y - w.h > 1.6 && p.y - w.h < 1.75, `eyes at ${p.y - w.h} m`);
    if (k % 5 === 0) assert.ok(!inside(p.x, -p.z), `in a wall at frame ${k}`);
    if (w.stop) continue;
    assert.ok(Math.hypot(p.x - w.x, p.z + w.n) < 0.2);
    world.camera.getWorldDirection(ahead);
    all++;
    if (ahead.x * w.dir[0] - ahead.z * w.dir[1] > 0.7) along++;
  }
  assert.ok(along / all > 0.95, `${along} of ${all}`);
  world.drag(0, -1.2); // look up at the towers
  world.update(world.table.start, 0.016, 0);
  assert.ok(world.camera.getWorldDirection(ahead).y > 0.8);
  world.firstPerson = false;
  assert.ok(mesh.material.colorWrite);
});

test("the model brings no lights or cameras of its own", async () => {
  (await model()).scene.traverse((o) => assert.ok(!o.isLight && !o.isCamera, o.name));
});

test("the minimap turns so that up is the way the camera looks", async () => {
  const close = (a, b) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-9, `${a} is not ${b}`));
  close(turned(0, 10, 0), [0, -10]); // facing north, north is up
  close(turned(10, 0, Math.PI / 2), [0, -10]); // facing east, east is up
  close(turned(0, 10, Math.PI / 2), [-10, 0]); // and north is to the left
  close(onRim([30, 40], [10, 20]), [10, 40 / 3]); // off the side
  close(onRim([10, -40], [10, 20]), [5, -20]); // off the top
  close(onRim([3, 14], [10, 20]), [3, 14]);
});

test("the minimap's dot is the store the trotter is in, or the next one", async () => {
  const { table } = createWorld(stretch(slice), await model());
  const at = (ms) => nextStop(slice, walkerAt(slice, table, ms))?.name;
  assert.equal(at(table.start), slice.stops[0].name);
  slice.stops.forEach((stop, i) => {
    assert.equal(at((stop.arrive + stop.depart) / 2), stop.name);
    if (slice.stops[i + 1]) assert.equal(at(stop.depart + 1000), slice.stops[i + 1].name);
  });
});

test("while walking, the route ahead is up the minimap", async () => {
  const world = createWorld(stretch(slice), await model());
  let up = 0;
  let all = 0;
  for (let ms = world.table.start; ms < world.table.end; ms += 100) {
    const w = world.update(ms, 0.1, 0);
    if (w.stop) continue;
    all++;
    if (turned(...w.dir, world.view)[1] < 0) up++;
  }
  assert.ok(up / all > 0.95, `${up} of ${all}`);
});

test("the buildings take a picked colour, and give it back", async () => {
  const world = createWorld(stretch(slice), await model());
  assert.match(world.buildingColor, /^#([0-9a-f]{2})\1\1$/); // gray to begin with
  world.buildingColor = "#3a5f7d";
  assert.equal(world.buildingColor, "#3a5f7d");
});

test("moving the time of day brightens the sky within half a second, and back", async () => {
  const world = createWorld(stretch(slice), await model());
  const light = () => world.scene.children.find((o) => o.isHemisphereLight).color.g;
  const { start } = world.table;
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
  const world = createWorld(stretch(slice), await model());
  const { start } = world.table;
  const at = (hours, weather) => {
    world.setWeather(weather);
    world.later = hours * 3_600_000;
    world.jump(start);
    return world.sun.intensity;
  };
  const noon = at(6, "clear");
  assert.ok(noon > 2);
  // Near noon it's in the south (+z), and low: this is January.
  const { x, y, z } = world.sun.position;
  assert.ok(z > 0.8 && Math.abs(x) < 0.2 && y > 0.4 && y < 0.5, `${x} ${y} ${z}`);
  assert.ok(at(3, "clear") > 0 && world.sun.position.x > 0); // morning: east
  assert.ok(at(9, "clear") > 0 && world.sun.position.x < 0); // afternoon: west
  assert.equal(at(0, "clear"), 0); // before dawn
  assert.equal(at(12, "clear"), 0); // evening
  assert.equal(at(6, "rain"), 0);
  assert.equal(at(6, "snow"), 0);
  assert.ok(at(6, "cloudy") < noon / 5);
});

test("the trotter is always in the sharp part of the shadows", async () => {
  const world = createWorld(stretch(slice), await model(), { later: 4 * 3_600_000 });
  world.camera.aspect = 16 / 9;
  world.camera.updateProjectionMatrix();
  const { shadow } = world.sun;
  for (let ms = world.table.start; ms < world.table.end; ms += 5000) {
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
    const world = createWorld(stretch(slice), await model(), { later });
    world.jump(world.table.start);
    const lights = world.scene.children.filter((o) => o.isDirectionalLight).map((l) => l.intensity * (l.color.r + l.color.g + l.color.b));
    console.log(`  ${later / 60_000} minutes later: E N W S ${lights.map((v) => v.toFixed(2)).join(" ")}`);
    assert.ok(Math.max(...lights) > 1.3 * Math.min(...lights));
  }
});

test("every weather runs, and the picture has light in it", async () => {
  for (const weather of Object.keys(WEATHER)) {
    const world = createWorld(stretch(slice), await model(), { weather });
    for (const at of [0, 0.5, 1]) {
      const ms = world.table.start + at * (world.table.end - world.table.start);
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

test("outside a McDonald's the camera waits where it is and turns to the next one", async () => {
  const world = createWorld(stretch(slice), await model());
  const [first, second] = slice.stops;
  const { position: p } = world.camera;
  const ahead = new THREE.Vector3();
  const from = first.arrive - 5000;
  world.jump(from);
  let before = null;
  let waited = null;
  let turn = 0;
  let most = 0;
  for (let ms = from; ms < first.depart + 10_000; ms += 16) {
    const w = world.update(ms, 0.016, 0);
    const was = ahead.clone();
    world.camera.getWorldDirection(ahead);
    if (before) {
      most = Math.max(most, p.distanceTo(before));
      turn = Math.max(turn, ahead.angleTo(was));
    }
    before = p.clone();
    if (!w.stop) continue;
    waited ??= p.clone();
    assert.ok(p.distanceTo(waited) < 0.1, "it moved");
    if (ms > first.arrive + 8000) {
      const to = new THREE.Vector3(second.at[0] - p.x, 0, -second.at[1] - p.z).normalize();
      assert.ok(ahead.clone().setY(0).normalize().angleTo(to) < 0.15, "not toward the next");
    }
  }
  assert.ok(waited);
  assert.ok(most < 0.15 && turn < 0.12, `jerky: ${most} m, ${turn} rad in a frame`);
});
