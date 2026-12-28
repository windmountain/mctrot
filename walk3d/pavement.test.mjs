// The wet pavement's shader, put together as three.js does it, and read by a
// real GLSL compiler if there's one about (GLSLANG=…); else only put together.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { createIsland, onIsland } from "./island.js";
import { createWorld, LOOK, STORM, visibilityIn, WEATHER } from "./scene.js";

globalThis.ProgressEvent ??= class {};
const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const sea = { texture: new THREE.Texture(), shore: [], west: 0, north: 0, wide: 1, high: 1 };
const island = createIsland(read("baked/island/city.json"), async (key) => read(`baked/island/${key}.json`), sea);
const place = onIsland(island, read("baked/walks/2027-01-02.json"));
const { start } = place.walk;
const { x, n } = place.walk.at(start);
for (let k = 0; k < 40 && !island.update(x, n, 1e9); k++) await new Promise((r) => setTimeout(r));
const glb = readFileSync(new URL("./trotter.glb", import.meta.url));
const world = createWorld(place, await new GLTFLoader().parseAsync(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.length), ""));
const materials = new Set();
island.group.traverse((o) => ["ground", "sidewalk"].includes(o.name) && materials.add(o.material));
const shaderOf = (m) => {
  const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.lambert.vertexShader, fragmentShader: THREE.ShaderLib.lambert.fragmentShader };
  m.onBeforeCompile(shader);
  return shader;
};

test("rain wets the ground over a few seconds, snow whitens it, and it clears", () => {
  assert.equal(materials.size, 3);
  const { value: road } = shaderOf([...materials].find((m) => m.color.r === LOOK.road)).uniforms.lying;
  let ms = start;
  const run = (seconds) => {
    for (let t = 0; t < seconds; t += 0.05) world.update((ms += 50), 0.05, 0);
  };
  run(1);
  assert.deepEqual(world.lying, [0, 0, 0, 0]);
  world.setWeather("rain");
  run(0.5);
  assert.ok(road.x > 0.1 && road.x < 0.7, `${road.x}`);
  run(8);
  assert.ok(road.x > 1 && road.y === 0);
  world.setWeather("snow");
  world.jump(ms); // at once
  assert.ok(world.lying[3] > 2 && world.lying[3] > world.lying[1]);
  world.groundAt = () => ({ road: { water: 0.2, snow: 0 }, walk: { water: 0.3, snow: 0.5 } });
  world.jump(ms);
  assert.deepEqual(world.lying, [0.2, 0, 0.3, 0.5]);
  world.groundAt = () => null;
  world.setWeather("clear");
  run(20);
  assert.ok(Math.max(...world.lying) < 0.001);
});

test("the sliders: how hard, the wind, and the ground whatever the weather", () => {
  let [ms, t] = [start, 0];
  const run = (seconds) => {
    for (let i = 0; i < seconds * 20; i++) world.update((ms += 50), 0.05, (t += 0.05));
  };
  world.setWeather("rain");
  run(1);
  const rain = world.scene.children.find((o) => o.isLineSegments).geometry;
  const [drops, fog] = [rain.drawRange.count, world.scene.fog.density];
  world.storm = { falling: 2 };
  run(5);
  assert.equal(rain.drawRange.count, 2 * drops);
  assert.ok(world.scene.fog.density > fog);
  // A gust doesn't throw the drops about: they've only had a frame to move.
  const at = () => [...rain.attributes.position.array.slice(0, 600)];
  const was = at();
  world.storm = { wind: 15 };
  run(0.05);
  const moved = at().filter((_, i) => i % 6 === 0).map((x, k) => Math.abs(x - was[6 * k])).filter((d) => d < 13); // the rest wrapped round
  assert.ok(Math.max(...moved) < 1.5, `${Math.max(...moved)} m`);
  // Up Manhattan's avenues, 29° east of north, is into the screen, -z.
  const blownBy = (from) => {
    world.storm = { wind: 10, from };
    run(0.05);
    const p = rain.attributes.position.array; // a drop's foot, then its head, behind it
    return [p[0] - p[3], p[2] - p[5]].map((v) => Math.round(v * 100) / 100 + 0);
  };
  assert.deepEqual(blownBy(209), [0, -0.45]);
  assert.deepEqual(blownBy(299), [0.45, 0]);
  world.storm = { wind: null, from: null };
  world.windAt = () => ({ speed: 8, from: 90 });
  run(0.05);
  assert.deepEqual(world.wind, { wind: 4, from: 90 });
  world.windAt = () => null;
  world.storm = { falling: 0, water: 0, snow: 3 };
  run(10);
  assert.equal(rain.drawRange.count, 0);
  assert.ok(world.lying[0] < 0.01 && world.lying[1] > 2.9 && world.lying[3] > 2.9);
  const { panelColor } = shaderOf([...materials][0]).uniforms;
  const glow = panelColor.value.r;
  world.storm = { panel: 2 * STORM.panel };
  run(0.05);
  assert.ok(glow > 0 && Math.abs(panelColor.value.r - 2 * glow) < 1e-6);
  world.storm = STORM;
  run(10);
  assert.ok(world.lying[0] > 1 && world.lying[1] < 0.01);
  assert.deepEqual(world.storm, STORM);
});

test("the haze is however far anyone can see, whatever the weather's called", () => {
  let ms = start;
  const run = (seconds) => {
    for (let i = 0; i < seconds * 20; i++) world.update((ms += 50), 0.05, 0);
  };
  const dome = world.scene.children.find((o) => o.renderOrder === -1).geometry.attributes.color;
  for (const kind of Object.keys(WEATHER)) {
    world.setWeather(kind);
    world.visibilityAt = () => 200;
    world.jump(ms);
    const { density } = world.scene.fog;
    assert.ok(Math.exp(-((density * 200) ** 2)) < 0.02 && Math.exp(-((density * 30) ** 2)) > 0.85, `${kind}: ${density}`);
    assert.ok([...dome.array].every(Number.isFinite), "a sky in fog");
    world.storm = { visibility: 5000 }; // by hand, over that
    run(12);
    assert.ok(Math.abs(world.visibility - 5000) < 50, `${world.visibility}`);
    world.storm = { visibility: null };
  }
  world.visibilityAt = () => null;
  const miles = (kind, rate) => visibilityIn(kind, rate) / 1609;
  console.log(`  miles: dry ${miles("clear", 0).toFixed(1)}, rain ${[0.5, 2, 6, 25].map((r) => miles("rain", r).toFixed(1))}, snow ${[0.3, 0.7, 2].map((r) => miles("snow", r).toFixed(1))}`);
  assert.equal(miles("cloudy", 0), miles("clear", 0));
  assert.ok(miles("rain", 2) > 3 && miles("rain", 2) < 6 && miles("snow", 2) < 0.75);
});

test("the light on the pavement comes from right where the window and the sign are", () => {
  const stop = place.walk.stops[0];
  island.update(...stop.door, 1e9);
  island.group.updateMatrixWorld(true);
  const { panelAt, panelSide, panelOut, panelTall } = shaderOf([...materials][0]).uniforms;
  for (const [i, name] of ["window", "sign"].entries()) {
    const meshes = [];
    island.group.traverse((o) => o.name === name && meshes.push(o));
    const from = (o) => o.getWorldPosition(new THREE.Vector3()).distanceTo(panelAt.value[i]);
    const mesh = meshes.sort((p, q) => from(p) - from(q))[0];
    assert.ok(from(mesh) < 0.1, `${name}: ${from(mesh)} m off`);
    // Its top corners, there and in the mesh.
    const box = new THREE.Box3().setFromObject(mesh).expandByScalar(0.12);
    for (const k of [-1, 1]) {
      const corner = panelAt.value[i].clone().addScaledVector(panelSide.value[i], k).setY(panelAt.value[i].y + panelTall.value[i]);
      assert.ok(box.containsPoint(corner), `${name}: ${corner.toArray()}`);
      assert.ok(!box.containsPoint(corner.clone().addScaledVector(panelSide.value[i], 0.4 * k)), `${name} is wider than its light`);
    }
  }
  const { door, normal } = stop;
  assert.ok(new THREE.Vector3(normal[0], 0, -normal[1]).dot(panelOut.value[0]) > 0.999);
  assert.ok(Math.hypot(panelAt.value[0].x - door[0], panelAt.value[0].z + door[1]) < 15);
});

test("the shader compiles", { skip: !process.env.GLSLANG && "no GLSLANG" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "pavement-"));
  const include = (code) => code.replace(/^[ \t]*#include +<([\w./]+)>/gm, (_, name) => include(THREE.ShaderChunk[name]));
  const unroll = (code) => code.replace(/#pragma unroll_loop_start\s+for\s*\(\s*int\s+i\s*=\s*(\d+)\s*;\s*i\s*<\s*(\d+)\s*;\s*i\s*\+\+\s*\)\s*{([\s\S]+?)}\s+#pragma unroll_loop_end/g, (_, a, b, body) =>
    Array.from({ length: b - a }, (_, i) => body.replace(/\[\s*i\s*\]/g, `[ ${+a + i} ]`).replace(/UNROLLED_LOOP_INDEX/g, +a + i)).join("\n"));
  const counts = { NUM_DIR_LIGHTS: 4, NUM_POINT_LIGHTS: 2, NUM_HEMI_LIGHTS: 1 };
  const finish = (code) => {
    let c = include(code).replace(/\b(NUM_\w+|UNION_CLIPPING_PLANES)\b/g, (name) => counts[name] ?? 0);
    return unroll(c).replace(/\bvarying\b/g, "VARY").replace(/\btexture2D\b/g, "texture");
  };
  const top = "#version 300 es\nprecision highp float;\nprecision highp int;\nprecision highp sampler2D;\n#define USE_FOG\n#define FOG_EXP2\n#define average averaged\n";
  for (const [i, m] of [...materials].entries()) {
    const { vertexShader, fragmentShader } = shaderOf(m);
    const vert = `${top}#define VARY out\nuniform mat4 modelMatrix, modelViewMatrix, projectionMatrix, viewMatrix;\nuniform mat3 normalMatrix;\nuniform vec3 cameraPosition;\nuniform bool isOrthographic;\nin vec3 position, normal;\nin vec2 uv;\n${finish(vertexShader)}`;
    const color = "vec4 linearToOutputTexel( vec4 v ) { return v; }\n";
    const frag = `${top}#define VARY in\nout highp vec4 pc_fragColor;\n#define gl_FragColor pc_fragColor\n#define OPAQUE\nuniform mat4 viewMatrix;\nuniform vec3 cameraPosition;\nuniform bool isOrthographic;\n${color}${finish(fragmentShader)}`;
    writeFileSync(join(dir, `${i}.vert`), vert);
    writeFileSync(join(dir, `${i}.frag`), frag);
    try {
      execFileSync(process.env.GLSLANG, ["-l", `${i}.vert`, `${i}.frag`], { cwd: dir, encoding: "utf8" });
    } catch (e) {
      assert.fail(`${dir}/${i}\n${e.stdout}`);
    }
  }
});
