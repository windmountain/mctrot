// The rivers. Needs what island.mjs, streets.mjs and the walks bake.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import * as THREE from "three";
import { createIsland } from "./island.js";
import { project } from "./snap.js";

const file = (p) => readFileSync(new URL(p, import.meta.url));
const read = (p) => JSON.parse(file(p));
const at = read("baked/streets.json");
const shore = read("baked/shore.json");
const [wide, high] = at.water;
const island = createIsland(read("baked/island/city.json"), async () => ({}), { texture: new THREE.Texture(), shore, west: at.west, north: at.north, wide, high });
const mesh = (name) => island.group.children.find((m) => m.name === name);

// The picture, read as the graphics card does: smoothly between its pixels.
const png = file("baked/water.png");
const [w, h] = [png.readUInt32BE(16), png.readUInt32BE(20)];
const start = png.indexOf("IDAT");
const raw = inflateSync(png.subarray(start + 4, start + 4 + png.readUInt32BE(start - 4)));
const pixel = (c, r) => raw[Math.max(0, Math.min(h - 1, r)) * (w + 1) + 1 + Math.max(0, Math.min(w - 1, c))];
function land(x, n) {
  const [u, v] = [((x - at.west) / wide) * w - 0.5, ((at.north - n) / high) * h - 0.5];
  const [c, r] = [Math.floor(u), Math.floor(v)];
  const [f, g] = [u - c, v - r];
  return (pixel(c, r) * (1 - f) + pixel(c + 1, r) * f) * (1 - g) + (pixel(c, r + 1) * (1 - f) + pixel(c + 1, r + 1) * f) * g >= 127.5;
}

test("land is land and water is water", () => {
  const spots = { "Times Square": [40.758, -73.9855, true], "Roosevelt Island": [40.7615, -73.95, true], "Long Island City": [40.7475, -73.952, true],
    "the East River off 34th Street": [40.7435, -73.9665, false], "the Hudson off 79th Street": [40.7875, -73.9925, false], "the harbor": [40.6985, -74.0195, false] };
  for (const [name, [lat, lon, dry]] of Object.entries(spots)) assert.equal(land(...project(lat, lon)), dry, name);
});

test("neither walk is over water", () => {
  for (const day of ["2027-01-02", "2026-11-21"])
    assert.deepEqual(read(`baked/walks/${day}.json`).line.filter(([x, n]) => !land(x, n)), []);
});

test("the water is level, below the land, and the seawall reaches from one to the other", () => {
  const { y } = mesh("water").position;
  mesh("water").geometry.computeBoundingBox();
  const { min, max } = mesh("water").geometry.boundingBox;
  assert.ok(Math.abs(max.y - min.y) < 1e-6);
  let [low, all, steep] = [0, 0, 0];
  for (let x = at.west; x < at.west + wide; x += 10)
    for (let n = at.north - high; n < at.north; n += 10) if (land(x, n)) all++, (low += island.ground(x, n) < y);
  // Along the edge of the land, where there's water within 15 m.
  const banks = shore.flat().filter(([x, n]) => [[15, 0], [-15, 0], [0, 15], [0, -15]].some(([a, b]) => !land(x + a, n + b)));
  const heights = banks.map((p) => island.ground(...p)).sort((a, b) => a - b);
  steep = heights.at(-1);
  console.log(`  water at ${y} m, ${((100 * low) / all).toFixed(3)}% of land lower; shore ${[0, 0.5, 0.99, 1].map((q) => heights[Math.floor(q * (heights.length - 1))].toFixed(1)).join(" / ")} m`);
  assert.ok(low / all < 0.0005); // the ways down to the tunnels
  assert.ok(heights[0] > y && heights[Math.floor(0.99 * heights.length)] < 8);
  const wall = mesh("seawall").geometry.attributes.position;
  for (let i = 0; i < wall.count; i += 6) assert.ok(wall.getY(i) < y && wall.getY(i + 2) > y);
  // No more hills by the Queensboro's banks, from its deck.
  const near = banks.filter(([x, n]) => x > 2100 && x < 3200 && Math.abs(n + 2800) < 150);
  assert.ok(near.length > 5 && near.every((p) => island.ground(...p) < 8), near.map((p) => island.ground(...p).toFixed(1)).join(" "));
});

test("the ground is cut at the shore by its material", () => {
  island.update(...project(40.758, -73.9855), 1e9);
  const { material } = mesh("ground");
  const { vertexShader, fragmentShader } = THREE.ShaderLib.lambert;
  const shader = { uniforms: {}, vertexShader, fragmentShader };
  material.onBeforeCompile(shader);
  assert.ok(shader.uniforms.sea && shader.uniforms.seaBox);
  assert.match(shader.vertexShader, /vSpot = /);
  assert.match(shader.fragmentShader, /\.r < 0\.5 \) discard;/);
  const sea = { uniforms: {}, vertexShader, fragmentShader };
  mesh("water").material.onBeforeCompile(sea);
  assert.match(sea.fragmentShader, /\.r >= 0\.5 \) discard;/);
  assert.notEqual(mesh("water").material.customProgramCacheKey(), material.customProgramCacheKey()); // or they'd share a shader
});
