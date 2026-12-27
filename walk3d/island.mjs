// All of Manhattan for the 3D walk, in static files:
//
//   baked/island/city.json      heights, buildings and McDonald's, loaded once
//   baked/island/<c>_<r>.json   a 240 m tile: sidewalks, curbs, streets for the
//                               minimap, and which buildings can be seen from it
//
//   node island.mjs             after walkable.mjs; needs data/ and ogr2ogr
//
// Metres are snap.js's: x crosstown, y uptown, turned to the street grid.
// Whole numbers in the files are centimetres, each point given as the step
// from the one before, which is what makes them compress well. island.js
// reads them.
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { gzipSync } from "node:zlib";
import { ShapeUtils, Vector2 } from "three";
import { createHeights } from "./heights.js";
import { KIND, project } from "./snap.js";

const TILE = 240; // m
const CELL = 20; // m, the terrain grid
const TOWER = 120; // m: this tall and it's always drawn, from anywhere
const SIGHT = 1400; // m: beyond this the haze has everything else
const BANK = 2.5; // m: how high the shore is, near enough, where no height says
const FT = 0.3048;
const cm = (v) => Math.round(v * 100);
const tileOf = (x, y) => `${Math.floor(x / TILE)}_${Math.floor(y / TILE)}`;
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

// Points as steps, in centimetres from `origin`.
function steps(points, origin) {
  let [px, py] = [0, 0];
  return points.flatMap(([x, y]) => {
    const [a, b] = [cm(x - origin[0]), cm(y - origin[1])];
    const d = [a - px, b - py];
    [px, py] = [a, b];
    return d;
  });
}
const corner = (key) => key.split("_").map((v) => v * TILE);
const ringsOf = (g) => (g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : []);
const open = (ring) => {
  const r = ring.map(([lon, lat]) => project(lat, lon));
  return dist(r[0], r.at(-1)) < 0.01 ? r.slice(0, -1) : r;
};
function clip(poly, inside) {
  const o = [];
  for (let i = 0; i < poly.length; i++) {
    const [a, b] = [poly[i], poly[(i + 1) % poly.length]];
    const [da, db] = [inside(a), inside(b)];
    if (da >= 0) o.push(a);
    if (da >= 0 !== db >= 0) o.push(lerp(a, b, da / (da - db)));
  }
  return o;
}
const clipTo = (poly, x, y, size) =>
  [(p) => p[0] - x, (p) => x + size - p[0], (p) => p[1] - y, (p) => y + size - p[1]].reduce((q, f) => (q.length ? clip(q, f) : q), poly);
function features(file, k = 0, of = 1) {
  const text = readFileSync(file, "utf8");
  const out = [];
  for (let at = 0, i = 0; at < text.length; i++) {
    let end = text.indexOf("\n", at);
    if (end < 0) end = text.length;
    if (i % of === k && end > at) out.push(JSON.parse(text.slice(at, end)));
    at = end + 1;
  }
  return out.filter((f) => f.geometry);
}

// ---------- workers ----------
// Sidewalks: triangulated, then cut along the terrain's triangles so they lie
// exactly on it. Each piece is convex: [how many corners, then the corners].
const UP_ON_A_BRIDGE = new Set(["10380000921.0"]); // the Queensboro's path: not on the ground
function pave({ file, k, of, wanted }) {
  const tiles = new Map();
  const tile = (key) => {
    if (!tiles.has(key)) tiles.set(key, { walk: [], curb: [] });
    return tiles.get(key);
  };
  const keep = new Set(wanted);
  for (const f of features(file, k, of).filter((f) => !UP_ON_A_BRIDGE.has(f.properties.source_id)))
    for (const polygon of ringsOf(f.geometry)) {
      const v = polygon.map((r) => open(r).map((p) => new Vector2(...p))).filter((r) => r.length > 2);
      if (!v.length || !v[0].some((p) => keep.has(tileOf(p.x, p.y)))) continue;
      if (ShapeUtils.area(v[0]) < 0) v[0].reverse();
      for (const h of v.slice(1)) if (ShapeUtils.area(h) > 0) h.reverse();
      const flat = v.flat();
      for (const t of ShapeUtils.triangulateShape(v[0], v.slice(1))) {
        const tri = t.map((i) => [flat[i].x, flat[i].y]);
        const [xs, ys] = [0, 1].map((i) => tri.map((p) => p[i]));
        for (let c = Math.floor(Math.min(...xs) / CELL); c <= Math.floor(Math.max(...xs) / CELL); c++)
          for (let r = Math.floor(Math.min(...ys) / CELL); r <= Math.floor(Math.max(...ys) / CELL); r++) {
            const [x, y] = [c * CELL, r * CELL];
            const key = tileOf(x + 1, y + 1);
            if (!keep.has(key)) continue;
            const cell = clipTo(tri, x, y, CELL);
            if (cell.length < 3) continue;
            for (const side of [1, -1]) {
              const half = clip(cell, (p) => side * (CELL - (p[0] - x) - (p[1] - y)));
              if (half.length < 3 || Math.abs(ShapeUtils.area(half.map((p) => new Vector2(...p)))) < 0.002) continue;
              tile(key).walk.push(half);
            }
          }
      }
      for (const ring of v) {
        let run = null;
        for (let i = 0; i < ring.length; i++) {
          const [a, b] = [ring[i], ring[(i + 1) % ring.length]];
          const key = tileOf(a.x, a.y);
          if (!keep.has(key)) run = null;
          else {
            if (run?.key !== key) tile(key).curb.push((run = { key, points: [[a.x, a.y]] }).points);
            run.points.push([b.x, b.y]);
          }
        }
      }
    }
  return [...tiles].map(([key, t]) => {
    const o = corner(key);
    // One long list of steps; the counts are apart, as they compress better.
    return [key, {
      walk: [t.walk.map((p) => p.length), steps(t.walk.flat(), o)],
      curb: [t.curb.map((p) => p.length), steps(t.curb.flat(), o)],
    }];
  });
}

// What can be seen: from the streets, look out in every direction. A building
// is seen if it rises above everything nearer that way.
function look({ raster, tops, spots, tall }) {
  const { x0, y1, cols, rows, cell } = raster;
  const ids = new Uint16Array(raster.ids);
  const top = new Float32Array(tops);
  const most = top.reduce((a, t, i) => (tall[i] ? a : Math.max(a, t)), 0);
  const seen = new Map();
  const RAYS = 720;
  for (const [x, y, eye, keys] of spots) {
    const found = new Set();
    for (let a = 0; a < RAYS; a++) {
      const dx = Math.cos((a / RAYS) * 2 * Math.PI);
      const dy = Math.sin((a / RAYS) * 2 * Math.PI);
      let horizon = -Infinity;
      for (let d = 1; d < SIGHT && horizon * d < most - eye; d += cell) {
        const c = Math.floor((x + dx * d - x0) / cell);
        const r = Math.floor((y1 - y - dy * d) / cell);
        if (c < 0 || r < 0 || c >= cols || r >= rows) break;
        const b = ids[r * cols + c];
        if (!b) continue;
        const slope = (top[b - 1] - eye) / d;
        if (slope > horizon) {
          horizon = slope;
          found.add(b - 1);
        }
      }
    }
    for (const key of keys) {
      if (!seen.has(key)) seen.set(key, new Set());
      const s = seen.get(key);
      for (const b of found) if (!tall[b]) s.add(b);
    }
  }
  return [...seen].map(([key, s]) => [key, [...s]]);
}

if (!isMainThread) parentPort.postMessage({ pave, look }[workerData.job](workerData));
else await main();

async function main() {
  const started = performance.now();
  const say = (what) => console.log(`${((performance.now() - started) / 1000).toFixed(0).padStart(4)} s  ${what}`);
  const N = Math.max(1, availableParallelism() - 1);
  const all = (job, data) =>
    Promise.all(data.map((d) => new Promise((done, fail) =>
      new Worker(new URL(import.meta.url), { workerData: { job, ...d } }).once("message", done).once("error", fail)))).then((r) => r.flat());
  const here = (p) => fileURLToPath(new URL(p, import.meta.url));
  const out = here("baked/island/");
  const walkable = { ...JSON.parse(readFileSync(here("baked/walkable.json"), "utf8")), kind: readFileSync(here("baked/walkable.bin")) };
  const kindAt = (x, y) => walkable.kind[Math.floor(walkable.north - y) * walkable.cols + Math.floor(x - walkable.west)];

  const tmp = mkdtempSync(join(tmpdir(), "island-"));
  const load = async (name, select) => {
    const file = join(tmp, `${name}.jsonl`);
    await promisify(execFile)("ogr2ogr", ["-f", "GeoJSONSeq", file, here(`../data/${name}.geojson`), "-select", select,
      "-spat", "-74.03", "40.69", "-73.9", "40.885", "-lco", "COORDINATE_PRECISION=7"]);
    return file;
  };
  const files = Object.fromEntries(await Promise.all(
    Object.entries({ "spot-elevations": "elevation", "sidewalk-polygons": "source_id", roadbed: "", "building-footprints": "ground_elevation,height_roof" })
      .map(async ([name, select]) => [name, await load(name, select)])));
  say("read the city's data");

  // ---------- which tiles: any that hold some of the borough ----------
  const boroughs = JSON.parse(readFileSync(here("../data/borough-boundaries.geojson"), "utf8")).features;
  const shore = boroughs
    .find((f) => Object.values(f.properties).includes("Manhattan")).geometry.coordinates.flat().map(open);
  const wanted = new Set();
  for (const ring of shore)
    for (const p of ring) wanted.add(tileOf(...p));
  const span = (i) => [Math.min(...shore.flat().map((p) => p[i])), Math.max(...shore.flat().map((p) => p[i]))];
  const [[xa, xb], [ya, yb]] = [span(0), span(1)];
  for (let x = Math.floor(xa / TILE) * TILE + TILE / 2; x < xb + TILE; x += TILE)
    for (let y = Math.floor(ya / TILE) * TILE + TILE / 2; y < yb + TILE; y += TILE) {
      let odd = false;
      for (const r of shore)
        for (let i = 0, j = r.length - 1; i < r.length; j = i++)
          if (r[i][1] > y !== r[j][1] > y && x < r[i][0] + ((y - r[i][1]) / (r[j][1] - r[i][1])) * (r[j][0] - r[i][0])) odd = !odd;
      if (odd) wanted.add(tileOf(x, y));
    }

  // ---------- the ground: each height the nearest spot elevations', averaged ----------
  const [cs, rs] = [0, 1].map((i) => [...wanted].map((k) => +k.split("_")[i]));
  const [c0, c1, r0, r1] = [Math.min(...cs) - 1, Math.max(...cs) + 1, Math.min(...rs) - 1, Math.max(...rs) + 1];
  const terrain = { x: c0 * TILE, y: r0 * TILE, cell: CELL, cols: ((c1 - c0 + 1) * TILE) / CELL + 1, rows: ((r1 - r0 + 1) * TILE) / CELL + 1, heights: [] };
  // What's land, by rows 5 m apart: where each row crosses a shore.
  const crossings = new Map();
  for (const f of boroughs)
    for (const ring of f.geometry.coordinates.flat().map(open))
      ring.forEach((a, i) => {
        const b = ring[(i + 1) % ring.length];
        for (let r = Math.ceil(Math.min(a[1], b[1]) / 5); r * 5 < Math.max(a[1], b[1]); r++) {
          if (!crossings.has(r)) crossings.set(r, []);
          crossings.get(r).push(a[0] + ((r * 5 - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
        }
      });
  const onLand = ([x, y]) => (crossings.get(Math.round(y / 5)) ?? []).filter((c) => c < x).length % 2 === 1;
  const B = 80;
  let wet = 0;
  const buckets = new Map();
  for (const f of features(files["spot-elevations"])) {
    const [lon, lat] = f.geometry.coordinates;
    const p = [...project(lat, lon), +f.properties.elevation * FT];
    if (!onLand(p)) { // over the river: a bridge
      wet++;
      continue;
    }
    const k = `${Math.floor(p[0] / B)},${Math.floor(p[1] / B)}`;
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(p);
  }
  // The shore itself, every 20 m, wherever there's water on one side: few
  // heights are near it, and those a bank or a cliff away.
  for (const f of boroughs)
    for (const ring of f.geometry.coordinates.flat().map(open)) {
      let since = 20;
      ring.forEach((a, i) => {
        const b = ring[(i + 1) % ring.length];
        const long = dist(a, b);
        if (!long) return;
        const [ux, uy] = [(b[0] - a[0]) / long, (b[1] - a[1]) / long];
        for (; since < long; since += 20) {
          const [x, y] = [a[0] + ux * since, a[1] + uy * since];
          if (onLand([x - uy * 15, y + ux * 15]) && onLand([x + uy * 15, y - ux * 15])) continue; // another borough
          const k = `${Math.floor(x / B)},${Math.floor(y / B)}`;
          if (!buckets.has(k)) buckets.set(k, []);
          buckets.get(k).push([x, y, BANK]);
        }
        since -= long;
      });
    }
  // Some are on bridges and ramps, unmarked: the Queensboro's made a hill of
  // First Avenue. Those have much lower ground on both sides, where a real
  // hillside has it on one. Farther off, it has to be very much lower.
  const raised = (p) => {
    const lower = [];
    for (let i = -2; i <= 2; i++)
      for (let j = -2; j <= 2; j++)
        for (const q of buckets.get(`${Math.floor(p[0] / B) + i},${Math.floor(p[1] / B) + j}`) ?? []) {
          const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
          if (d > 0 && d <= 120 && p[2] - q[2] > (d <= 60 ? 2 + 0.1 * d : 25)) lower.push([(q[0] - p[0]) / d, (q[1] - p[1]) / d]);
        }
    return lower.some((u, i) => lower.slice(i + 1).some((v) => u[0] * v[0] + u[1] * v[1] < -0.7));
  };
  const bridges = new Set([...buckets.values()].flat().filter(raised));
  for (const [k, points] of buckets) buckets.set(k, points.filter((p) => !bridges.has(p)));
  say(`left out ${bridges.size} heights on bridges over land, ${wet} over water`);
  for (let r = 0; r < terrain.rows; r++)
    for (let c = 0; c < terrain.cols; c++) {
      const [x, y] = [terrain.x + c * CELL, terrain.y + r * CELL];
      let near = [];
      for (let ring = 1; ring <= 6 && near.length < 6; ring++) {
        near = [];
        for (let i = -ring; i <= ring; i++)
          for (let j = -ring; j <= ring; j++) near.push(...(buckets.get(`${Math.floor(x / B) + i},${Math.floor(y / B) + j}`) ?? []));
      }
      near = near.map((s) => [Math.hypot(s[0] - x, s[1] - y), s[2]]).sort((a, b) => a[0] - b[0]).slice(0, 8);
      let [sum, weight] = [0, 0];
      for (const [d, h] of near) {
        const w = 1 / (d * d + 100);
        sum += w * h;
        weight += w;
      }
      terrain.heights.push(weight ? cm(sum / weight) : 0); // no points: open water
    }
  const ground = createHeights(terrain);
  say(`${wanted.size} tiles; ${terrain.cols} × ${terrain.rows} heights`);

  // ---------- buildings ----------
  const buildings = [];
  for (const f of features(files["building-footprints"])) {
    const base = +f.properties.ground_elevation * FT;
    const height = +f.properties.height_roof * FT;
    if (!(height > 2)) continue;
    const rings = ringsOf(f.geometry).map(([ring]) => {
      const r = open(ring);
      return ShapeUtils.area(r.map((p) => new Vector2(...p))) > 0 ? r : r.reverse();
    }).filter((r) => r.length > 2);
    if (rings.length) buildings.push({ base, height, rings, home: tileOf(...rings[0][0]) });
  }
  buildings.sort((a, b) => (a.home < b.home ? -1 : a.home > b.home ? 1 : 0));
  if (buildings.length > 65_534) throw new Error("Too many buildings for 16-bit ids");
  const tall = buildings.map((b) => b.height >= TOWER);
  // Which building is where, 2 m to a square; the tallest wins.
  const raster = { x0: terrain.x, y1: terrain.y + (terrain.rows - 1) * CELL, cell: 2, cols: ((terrain.cols - 1) * CELL) / 2, rows: ((terrain.rows - 1) * CELL) / 2 };
  raster.ids = new SharedArrayBuffer(raster.cols * raster.rows * 2);
  const ids = new Uint16Array(raster.ids);
  for (const i of buildings.map((_, i) => i).sort((a, b) => buildings[a].base + buildings[a].height - buildings[b].base - buildings[b].height))
    for (const ring of buildings[i].rings) {
      const ys = ring.map((p) => p[1]);
      for (let r = Math.max(0, Math.floor((raster.y1 - Math.max(...ys)) / 2)); r <= Math.min(raster.rows - 1, (raster.y1 - Math.min(...ys)) / 2); r++) {
        const y = raster.y1 - (r + 0.5) * 2;
        const xs = [];
        for (let a = 0, b = ring.length - 1; a < ring.length; b = a++)
          if (ring[a][1] > y !== ring[b][1] > y) xs.push(ring[a][0] + ((y - ring[a][1]) / (ring[b][1] - ring[a][1])) * (ring[b][0] - ring[a][0]));
        xs.sort((a, b) => a - b);
        for (let k = 0; k + 1 < xs.length; k += 2)
          for (let c = Math.max(0, Math.ceil((xs[k] - raster.x0) / 2 - 0.5)); c <= Math.min(raster.cols - 1, (xs[k + 1] - raster.x0) / 2 - 0.5); c++) ids[r * raster.cols + c] = i + 1;
      }
    }
  say(`${buildings.length} buildings, ${tall.filter(Boolean).length} of them towers`);

  // Look out from every 12 m of street, sidewalk and park. The camera can be
  // a few metres over a tile's edge, so spots near one count for both sides.
  const spots = [];
  for (const key of wanted) {
    const [tx, ty] = corner(key);
    for (let x = tx + 6; x < tx + TILE; x += 12)
      for (let y = ty + 6; y < ty + TILE; y += 12) {
        const kind = kindAt(x, y);
        if (kind === undefined || kind === KIND.building || kind === KIND.other) continue;
        const keys = new Set([-10, 0, 10].flatMap((i) => [-10, 0, 10].map((j) => tileOf(x + i, y + j))));
        spots.push([x, y, ground(x, y) + 3, [...keys].filter((k) => wanted.has(k))]);
      }
  }
  const tops = Float32Array.from(buildings, (b) => b.base + b.height).buffer;
  const share = (list) => Array.from({ length: N }, (_, k) => list.filter((_, i) => i % N === k));
  const seen = new Map();
  for (const [key, list] of await all("look", share(spots).map((s) => ({ raster, tops, tall, spots: s })))) {
    if (!seen.has(key)) seen.set(key, new Set());
    for (const b of list) seen.get(key).add(b);
  }
  const ever = new Set(buildings.flatMap((_, i) => (tall[i] ? [i] : [])));
  for (const s of seen.values()) for (const b of s) ever.add(b);
  const kept = [...ever].sort((a, b) => a - b);
  const renumber = new Map(kept.map((b, i) => [b, i]));
  say(`looked out from ${spots.length} spots; ${kept.length} buildings can be seen from somewhere`);

  // ---------- McDonald's ----------
  // The data doesn't say which wall is theirs: take the one nearest the map
  // point that faces a sidewalk, preferring walls wide enough for a sign.
  let guessed = 0;
  const stores = JSON.parse(readFileSync(here("../data/manhattan-mcdonalds-locations.geojson"), "utf8")).features.flatMap((f) => {
    const p = project(f.geometry.coordinates[1], f.geometry.coordinates[0]);
    if (!wanted.has(tileOf(...p))) return [];
    const candidates = [];
    for (const b of buildings) {
      if (dist(b.rings[0][0], p) > 300) continue;
      for (const ring of b.rings)
        for (let i = 0; i < ring.length; i++) {
          const [a, c] = [ring[i], ring[(i + 1) % ring.length]];
          const len = dist(a, c);
          if (len < 3.5) continue;
          const width = Math.min(len, 9);
          const u = ((p[0] - a[0]) * (c[0] - a[0]) + (p[1] - a[1]) * (c[1] - a[1])) / (len * len);
          const at = lerp(a, c, Math.max(width / 2 / len, Math.min(1 - width / 2 / len, u)));
          const d = dist(at, p);
          if (d > 60) continue;
          const normal = [(c[1] - a[1]) / len, -(c[0] - a[0]) / len]; // out of the building
          const out = (m) => kindAt(at[0] + normal[0] * m, at[1] + normal[1] * m);
          const faces = out(2) === KIND.sidewalk && out(3.5) !== KIND.building;
          candidates.push({ score: d - width + (faces ? 0 : 100), at, normal, width, faces });
        }
    }
    const best = candidates.sort((a, b) => a.score - b.score)[0];
    if (!best) {
      say(`no wall near ${f.properties.shortDescription}, left out`);
      return [];
    }
    if (!best.faces) guessed++;
    return {
      id: f.properties.nationalStoreNumber, name: f.properties.shortDescription.trim(), map: p.map(cm), at: best.at.map(cm), normal: best.normal.map((v) => +v.toFixed(4)), width: cm(best.width),
      door: [0, 1].map((i) => cm(best.at[i] + best.normal[i] * 1.5)),
    };
  });
  say(`${stores.length} McDonald's; ${guessed} with no wall on a sidewalk near`);

  // ---------- sidewalks and streets ----------
  const tiles = new Map([...wanted].map((k) => [k, { see: [], walk: [], curb: [], road: [] }]));
  for (const [key, t] of await all("pave", Array.from({ length: N }, (_, k) => ({ file: files["sidewalk-polygons"], k, of: N, wanted: [...wanted] })))) {
    tiles.get(key).walk.push(t.walk);
    tiles.get(key).curb.push(t.curb);
  }
  for (const f of features(files.roadbed))
    for (const polygon of ringsOf(f.geometry)) {
      const rings = polygon.map(open);
      const [xs, ys] = [0, 1].map((i) => rings[0].map((p) => p[i]));
      for (let c = Math.floor(Math.min(...xs) / TILE); c <= Math.floor(Math.max(...xs) / TILE); c++)
        for (let r = Math.floor(Math.min(...ys) / TILE); r <= Math.floor(Math.max(...ys) / TILE); r++) {
          const key = `${c}_${r}`;
          if (!wanted.has(key)) continue;
          const cut = rings.map((ring) => clipTo(ring, c * TILE, r * TILE, TILE)).filter((q) => q.length > 2);
          if (cut.length) tiles.get(key).road.push(cut.map((q) => steps(q, corner(key))));
        }
    }
  rmSync(tmp, { recursive: true });
  for (const [key, s] of seen) {
    let last = 0;
    tiles.get(key).see = [...s].map((b) => renumber.get(b)).sort((a, b) => a - b).map((b) => [b - last, (last = b)][0]);
  }
  say("paved");

  // ---------- out ----------
  mkdirSync(out, { recursive: true });
  for (const f of readdirSync(out)) rmSync(join(out, f));
  const sizes = [];
  const write = (name, what) => {
    const s = JSON.stringify(what);
    writeFileSync(join(out, name), s);
    sizes.push([name, s.length, gzipSync(s).length]);
  };
  write("city.json", {
    tile: TILE,
    tower: cm(TOWER),
    curb: 15,
    terrain: { ...terrain, heights: terrain.heights.map((h, i, a) => (i % terrain.cols ? h - a[i - 1] : h)) },
    // Each: ground, height, then its rings as steps, the first from the tiles' origin.
    buildings: kept.map((i) => {
      const b = buildings[i];
      return [cm(b.base), cm(b.height), ...b.rings.map((r) => steps(r, [0, 0]))];
    }),
    stores,
    tiles: [...tiles.keys()],
  });
  for (const [key, t] of tiles) write(`${key}.json`, t);
  const [city, ...rest] = sizes;
  const gz = rest.map((s) => s[2]).sort((a, b) => a - b);
  const mb = (v) => (v / 1e6).toFixed(1);
  say(`city.json ${mb(city[1])} MB, ${mb(city[2])} gzipped; tiles ${mb(rest.reduce((a, s) => a + s[1], 0))} MB, ${mb(gz.reduce((a, b) => a + b))} gzipped, ${Math.round(gz[gz.length >> 1] / 1000)} KB typical, ${Math.round(gz.at(-1) / 1000)} KB most`);
  const counts = [...seen.values()].map((s) => s.size).sort((a, b) => a - b);
  say(`buildings seen from a tile: ${counts[counts.length >> 1]} typical, ${counts.at(-1)} most`);
}
