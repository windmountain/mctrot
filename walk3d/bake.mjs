// Turns the city's data into one small file for the 3D walk (index.html):
// baked/slice.json, plus baked/sky.js and sun.js, which are the recorder's
// own sky simulation with its types stripped, so the two never disagree.
//
//   node bake.mjs [first stop] [last stop]     default SHORTY "PIANO FACTORY"
//
// Needs data/ (fetch.py) and ogr2ogr. The route is recorder/route-plan.gpx.
//
// Everything is in metres from ORIGIN: x east, n north, heights above the
// city's datum. (three.js has z pointing south: z = -n.)
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ShapeUtils, Vector2 } from "three";

const root = fileURLToPath(new URL("../", import.meta.url));
const out = fileURLToPath(new URL("./baked/", import.meta.url));
const [firstStop = "SHORTY", lastStop = "PIANO FACTORY"] = process.argv.slice(2);

const FT = 0.3048;
const LEAD_IN = 120; // m walked before the first stop
const SIGHT = 1400; // m: beyond this the fog has everything
const SIDEWALKS_WITHIN = 350; // m of the route
const CELL = 20; // m: the terrain grid
const CURB = 0.15;

// ---------- the route ----------
const gpx = readFileSync(join(root, "recorder/route-plan.gpx"), "utf8");
const unxml = (s) => s.replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const allStops = [...gpx.matchAll(/<wpt lat="([^"]+)" lon="([^"]+)">([\s\S]*?)<\/wpt>/g)].map((m) => ({
  lat: +m[1],
  lon: +m[2],
  name: unxml(/<name>(.*?)<\/name>/.exec(m[3])[1]),
  arrive: Date.parse(/<mctrot:arrive>(.*?)</.exec(m[3])[1]),
  depart: Date.parse(/<mctrot:depart>(.*?)</.exec(m[3])[1]),
}));
const from = allStops.findIndex((s) => s.name === firstStop);
const to = allStops.findIndex((s) => s.name === lastStop);
if (from < 0 || to < from) throw new Error(`No such stretch: ${firstStop} to ${lastStop}`);
const chosen = allStops.slice(from, to + 1);

const ORIGIN = {
  lat: chosen.reduce((a, s) => a + s.lat, 0) / chosen.length,
  lon: chosen.reduce((a, s) => a + s.lon, 0) / chosen.length,
};
const M_LAT = 111_320;
const M_LON = M_LAT * Math.cos((ORIGIN.lat * Math.PI) / 180);
const project = ([lon, lat]) => [(lon - ORIGIN.lon) * M_LON, (lat - ORIGIN.lat) * M_LAT];

const track = [...gpx.matchAll(/<trkpt lat="([^"]+)" lon="([^"]+)"/g)].map((m) => project([+m[2], +m[1]]));
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
function nearestOn(a, b, p) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  const q = [a[0] + t * dx, a[1] + t * dy];
  return { q, t, d: dist(p, q) };
}
// Where each stop falls along the track. It passes some places twice, so
// all the stops are matched at once: in order, as close as possible overall.
const cum = [0];
for (let i = 1; i < track.length; i++) cum.push(cum[i - 1] + dist(track[i - 1], track[i]));
const pointAt = (s) => {
  const i = Math.max(1, cum.findIndex((c) => c >= s));
  return lerp(track[i - 1], track[i], (s - cum[i - 1]) / (cum[i] - cum[i - 1] || 1));
};
const along = (() => {
  const STEP = 5;
  const places = Array.from({ length: Math.floor(cum.at(-1) / STEP) + 1 }, (_, i) => pointAt(i * STEP));
  let total = new Float64Array(places.length); // best so far, with the last stop at or before here
  const picks = allStops.map((s) => {
    const p = project([s.lon, s.lat]);
    const next = new Float64Array(places.length);
    const pick = new Int32Array(places.length);
    for (let i = 0; i < places.length; i++) {
      const here = total[i] + dist(places[i], p) ** 2;
      const better = i === 0 || here < next[i - 1];
      next[i] = better ? here : next[i - 1];
      pick[i] = better ? i : pick[i - 1];
    }
    total = next;
    return pick;
  });
  const at = [];
  for (let k = picks.length - 1, i = places.length - 1; k >= 0; k--) at[k] = i = picks[k][i];
  return at.map((i) => i * STEP);
})();
const cutTrack = (a, b) => [pointAt(a), ...track.filter((_, i) => cum[i] > a && cum[i] < b), pointAt(b)];
const startAt = Math.max(0, along[from] - LEAD_IN);
const plan = cutTrack(startAt, along[to]);

const box = (pad) => {
  const xs = plan.map((p) => p[0]);
  const ns = plan.map((p) => p[1]);
  return [Math.min(...xs) - pad, Math.min(...ns) - pad, Math.max(...xs) + pad, Math.max(...ns) + pad];
};

// ---------- the city ----------
const tmp = mkdtempSync(join(tmpdir(), "walk3d-"));
function load(name, pad) {
  const [w, s, e, n] = box(pad);
  const ll = [w / M_LON + ORIGIN.lon, s / M_LAT + ORIGIN.lat, e / M_LON + ORIGIN.lon, n / M_LAT + ORIGIN.lat];
  const file = join(tmp, `${name}.geojson`);
  execFileSync("ogr2ogr", ["-f", "GeoJSON", file, join(root, `data/${name}.geojson`), "-spat", ...ll.map(String)]);
  return JSON.parse(readFileSync(file, "utf8")).features;
}
const open = (ring) => {
  const r = ring.map(project);
  return dist(r[0], r.at(-1)) < 0.01 ? r.slice(0, -1) : r;
};
const polygons = (f) =>
  (f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates).map((p) => p.map(open));

const spots = load("spot-elevations", SIGHT).map((f) => [...project(f.geometry.coordinates), f.properties.elevation * FT]);
const sidewalks = load("sidewalk-polygons", SIDEWALKS_WITHIN).flatMap(polygons);
const roads = load("roadbed", 370).flatMap(polygons);
const footprints = load("building-footprints", SIGHT)
  .map((f) => ({
    base: +f.properties.ground_elevation * FT,
    top: (+f.properties.ground_elevation + +f.properties.height_roof) * FT,
    polys: polygons(f),
  }))
  .filter((b) => Number.isFinite(b.top) && b.top - b.base > 2);
rmSync(tmp, { recursive: true });

// Terrain: heights on a grid, each the average of the nearest spot
// elevations, weighted by closeness. Cells split into two triangles.
const [gx, gn, gx1, gn1] = box(SIGHT - 200);
const cols = Math.ceil((gx1 - gx) / CELL) + 1;
const rows = Math.ceil((gn1 - gn) / CELL) + 1;
const buckets = new Map();
const B = 80;
for (const s of spots) {
  const k = `${Math.floor(s[0] / B)},${Math.floor(s[1] / B)}`;
  if (!buckets.has(k)) buckets.set(k, []);
  buckets.get(k).push(s);
}
const heights = [];
for (let r = 0; r < rows; r++)
  for (let c = 0; c < cols; c++) {
    const x = gx + c * CELL;
    const n = gn + r * CELL;
    let near = [];
    for (let ring = 1; ring <= 6 && near.length < 6; ring++) {
      near = [];
      for (let i = -ring; i <= ring; i++)
        for (let j = -ring; j <= ring; j++)
          near.push(...(buckets.get(`${Math.floor(x / B) + i},${Math.floor(n / B) + j}`) ?? []));
    }
    near = near.map((s) => [Math.hypot(s[0] - x, s[1] - n), s[2]]).sort((a, b) => a[0] - b[0]).slice(0, 8);
    let sum = 0;
    let weight = 0;
    for (const [d, h] of near) {
      const w = 1 / (d * d + 100);
      sum += w * h;
      weight += w;
    }
    heights.push(weight ? sum / weight : 0); // no points: open water
  }
function ground(x, n) {
  const u = Math.max(0, Math.min(cols - 1.001, (x - gx) / CELL));
  const v = Math.max(0, Math.min(rows - 1.001, (n - gn) / CELL));
  const c = Math.floor(u);
  const r = Math.floor(v);
  const [a, b, d, e] = [heights[r * cols + c], heights[r * cols + c + 1], heights[(r + 1) * cols + c], heights[(r + 1) * cols + c + 1]];
  const fu = u - c;
  const fv = v - r;
  return fu + fv <= 1 ? a + (b - a) * fu + (d - a) * fv : e + (d - e) * (1 - fu) + (b - e) * (1 - fv);
}

// ---------- rasters ----------
class Raster {
  constructor([w, s, e, n], cell, Type = Uint8Array) {
    Object.assign(this, { w, s, cell, cols: Math.ceil((e - w) / cell), rows: Math.ceil((n - s) / cell) });
    this.data = new Type(this.cols * this.rows);
  }
  index(x, n) {
    const c = Math.floor((x - this.w) / this.cell);
    const r = Math.floor((n - this.s) / this.cell);
    return c < 0 || r < 0 || c >= this.cols || r >= this.rows ? -1 : r * this.cols + c;
  }
  get(x, n) {
    const i = this.index(x, n);
    return i < 0 ? 0 : this.data[i];
  }
  // Even-odd scanline fill of rings (the outside and any holes).
  fill(rings, set) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const ring of rings) for (const p of ring) (lo = Math.min(lo, p[1])), (hi = Math.max(hi, p[1]));
    const r0 = Math.max(0, Math.floor((lo - this.s) / this.cell));
    const r1 = Math.min(this.rows - 1, Math.ceil((hi - this.s) / this.cell));
    for (let r = r0; r <= r1; r++) {
      const n = this.s + (r + 0.5) * this.cell;
      const xs = [];
      for (const ring of rings)
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const [a, b] = [ring[i], ring[j]];
          if (a[1] > n !== b[1] > n) xs.push(a[0] + ((n - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
        }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const c0 = Math.max(0, Math.ceil((xs[k] - this.w) / this.cell - 0.5));
        const c1 = Math.min(this.cols - 1, Math.floor((xs[k + 1] - this.w) / this.cell - 0.5));
        for (let c = c0; c <= c1; c++) set(r * this.cols + c);
      }
    }
  }
}
const OPEN = 0;
const ROAD = 1;
const WALK = 2;
const BUILT = 3;
const fine = new Raster(box(90), 0.5);
for (const [polys, kind] of [[roads, ROAD], [sidewalks, WALK], [footprints.flatMap((b) => b.polys), BUILT]])
  for (const p of polys) fine.fill(p, (i) => (fine.data[i] = kind));

// ---------- storefronts ----------
// The data doesn't say which wall is the McDonald's: take the one nearest
// its map point that faces a sidewalk, preferring walls wide enough for a
// sign. Wrong ones can be corrected by hand here later.
const stops = chosen.map((s) => {
  const p = project([s.lon, s.lat]);
  let best = null;
  for (const b of footprints)
    for (const [ring] of b.polys) {
      const ccw = ShapeUtils.area(ring.map((q) => new Vector2(...q))) > 0;
      for (let i = 0; i < ring.length; i++) {
        const [a, c] = ccw ? [ring[i], ring[(i + 1) % ring.length]] : [ring[(i + 1) % ring.length], ring[i]];
        const h = nearestOn(a, c, p);
        const len = dist(a, c);
        if (h.d > 45 || len < 3.5) continue;
        const width = Math.min(len, 9);
        const t = Math.max(width / 2 / len, Math.min(1 - width / 2 / len, h.t));
        const at = lerp(a, c, t);
        const normal = [(c[1] - a[1]) / len, -(c[0] - a[0]) / len]; // out of the building
        const out = (m) => fine.get(at[0] + normal[0] * m, at[1] + normal[1] * m);
        if (out(1.5) !== WALK || out(3) === BUILT) continue;
        const score = h.d - width;
        if (!best || score < best.score) best = { score, at, normal, width };
      }
    }
  if (!best) throw new Error(`No storefront wall for ${s.name}`);
  const door = [best.at[0] + best.normal[0] * 1.5, best.at[1] + best.normal[1] * 1.5];
  return { name: s.name, arrive: s.arrive, depart: s.depart, at: best.at, normal: best.normal, width: best.width, door };
});

// ---------- the walk ----------
// The plan is drawn to street-centre accuracy, so walk it properly: the
// cheapest way from door to door, on sidewalks where possible, never
// through a building, staying near the plan.
const grid = new Raster(box(80), 1);
const cost = new Float32Array(grid.cols * grid.rows);
for (let r = 0; r < grid.rows; r++)
  for (let c = 0; c < grid.cols; c++) {
    const x = grid.w + c + 0.5;
    const n = grid.s + r + 0.5;
    const kind = fine.get(x, n);
    let v = kind === WALK ? 1 : kind === ROAD ? 3 : 2;
    let clear = 3;
    for (const d of [0, 1, 2])
      for (let k = 0; k < 8 && clear > d; k++)
        if (fine.get(x + d * Math.cos((k * Math.PI) / 4), n + d * Math.sin((k * Math.PI) / 4)) === BUILT) clear = d;
    if (clear === 0) v = Infinity;
    else if (clear === 1) v += 4;
    else if (clear === 2) v += 1;
    let off = Infinity;
    for (let i = 1; i < plan.length; i++) off = Math.min(off, nearestOn(plan[i - 1], plan[i], [x, n]).d);
    if (off > 25) v += (off - 25) / 5;
    cost[r * grid.cols + c] = v;
  }
function route(a, b) {
  // The start and end may sit in a cell clipped by a wall: use the nearest free one.
  const free = (p) => {
    let best = -1;
    let bestD = Infinity;
    for (let i = -4; i <= 4; i++)
      for (let j = -4; j <= 4; j++) {
        const k = grid.index(p[0] + i, p[1] + j);
        if (k >= 0 && cost[k] < Infinity && Math.hypot(i, j) < bestD) (best = k), (bestD = Math.hypot(i, j));
      }
    return best;
  };
  const start = free(a);
  const goal = free(b);
  const g = new Float32Array(cost.length).fill(Infinity);
  const came = new Int32Array(cost.length).fill(-1);
  const heap = [[0, start]];
  const push = (e) => {
    let i = heap.push(e) - 1;
    while (i && heap[(i - 1) >> 1][0] > e[0]) (heap[i] = heap[(i - 1) >> 1]), (i = (i - 1) >> 1);
    heap[i] = e;
  };
  const pop = () => {
    const top = heap[0];
    const e = heap.pop();
    if (heap.length) {
      let i = 0;
      for (;;) {
        let k = 2 * i + 1;
        if (k >= heap.length) break;
        if (k + 1 < heap.length && heap[k + 1][0] < heap[k][0]) k++;
        if (heap[k][0] >= e[0]) break;
        heap[i] = heap[k];
        i = k;
      }
      heap[i] = e;
    }
    return top;
  };
  g[start] = 0;
  const gc = goal % grid.cols;
  const gr = Math.floor(goal / grid.cols);
  while (heap.length) {
    const [f, k] = pop();
    if (k === goal) break;
    const c = k % grid.cols;
    const r = Math.floor(k / grid.cols);
    if (f > g[k] + Math.hypot(c - gc, r - gr) + 1e-2) continue;
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++) {
        if ((!i && !j) || c + i < 0 || r + j < 0 || c + i >= grid.cols || r + j >= grid.rows) continue;
        const m = (r + j) * grid.cols + c + i;
        const d = g[k] + (Math.hypot(i, j) * (cost[k] + cost[m])) / 2;
        if (d < g[m]) {
          g[m] = d;
          came[m] = k;
          push([d + Math.hypot(c + i - gc, r + j - gr), m]);
        }
      }
  }
  if (g[goal] === Infinity) throw new Error("No way through");
  const cells = [];
  for (let k = goal; k !== -1; k = came[k]) cells.push([grid.w + (k % grid.cols) + 0.5, grid.s + Math.floor(k / grid.cols) + 0.5]);
  return [a, ...cells.reverse().slice(1, -1), b];
}
function resample(line, step) {
  const outLine = [line[0]];
  let left = step;
  for (let i = 1; i < line.length; i++) {
    let a = line[i - 1];
    let d = dist(a, line[i]);
    while (d >= left) {
      a = lerp(a, line[i], left / d);
      outLine.push(a);
      d = dist(a, line[i]);
      left = step;
    }
    left -= d;
  }
  if (dist(outLine.at(-1), line.at(-1)) > 1e-6) outLine.push(line.at(-1));
  return outLine;
}
// Round the grid's corners off, but never into a wall.
function smooth(line) {
  let l = resample(line, 1);
  for (let pass = 0; pass < 40; pass++)
    l = l.map((p, i) => {
      if (i === 0 || i === l.length - 1) return p;
      const q = [(l[i - 1][0] + 2 * p[0] + l[i + 1][0]) / 4, (l[i - 1][1] + 2 * p[1] + l[i + 1][1]) / 4];
      return fine.get(...q) === BUILT ? p : q;
    });
  return resample(l, 1);
}
const path = [];
let length = 0;
let previous = plan[0];
for (const s of stops) {
  const leg = smooth(route(previous, s.door));
  for (const p of path.length ? leg.slice(1) : leg) {
    if (path.length) length += dist(path.at(-1), p);
    path.push([p[0], p[1], ground(...p) + (fine.get(...p) === WALK ? CURB : 0), length]);
  }
  s.s = length;
  previous = s.door;
}
// Step up and down curbs over a stride or so, not in one frame.
for (let pass = 0; pass < 2; pass++) {
  const h = path.map((p) => p[2]);
  path.forEach((p, i) => (p[2] = ((h[i - 1] ?? h[i]) + h[i] + (h[i + 1] ?? h[i])) / 3));
}

// ---------- what can be seen ----------
// From points along the walk (and where the camera swings around them),
// look out in every direction: a building is seen if it rises above
// everything nearer in that direction. The rest are left out.
const far = new Raster(box(SIGHT), 2, Uint16Array);
const order = footprints.map((b, i) => i).sort((a, b) => footprints[a].top - footprints[b].top);
for (const i of order) for (const p of footprints[i].polys) far.fill(p, (k) => (far.data[k] = i + 1));
const seen = new Set();
const RAYS = 1440;
for (let i = 0; i < path.length; i += 8)
  for (const [ox, on] of [[0, 0], [5, 0], [-5, 0], [0, 5], [0, -5]]) {
    const x0 = path[i][0] + ox;
    const n0 = path[i][1] + on;
    if (fine.get(x0, n0) === BUILT) continue;
    const eye = path[i][2] + 3;
    for (let a = 0; a < RAYS; a++) {
      const dx = Math.cos((a / RAYS) * 2 * Math.PI);
      const dn = Math.sin((a / RAYS) * 2 * Math.PI);
      let horizon = -Infinity;
      for (let d = 1; d < SIGHT; d += 2) {
        const b = far.get(x0 + dx * d, n0 + dn * d);
        if (!b) continue;
        const slope = (footprints[b - 1].top - eye) / d;
        if (slope > horizon) {
          horizon = slope;
          seen.add(b - 1);
        }
      }
    }
  }

// ---------- sidewalks ----------
// Triangulated, then cut along the terrain's triangles so they lie exactly
// on it, a curb's height up.
const near = (x, n) => plan.some((_, i) => i && nearestOn(plan[i - 1], plan[i], [x, n]).d < SIDEWALKS_WITHIN);
function clip(poly, inside) {
  const o = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const da = inside(a);
    const db = inside(b);
    if (da >= 0) o.push(a);
    if (da >= 0 !== db >= 0) o.push(lerp(a, b, da / (da - db)));
  }
  return o;
}
const walkTops = [];
const curbs = [];
const round = (v, d = 2) => +v.toFixed(d);
for (const rings of sidewalks) {
  const v = rings.map((r) => r.map((p) => new Vector2(...p)));
  if (ShapeUtils.area(v[0]) < 0) v[0].reverse();
  for (const h of v.slice(1)) if (ShapeUtils.area(h) > 0) h.reverse();
  const flat = v.flat();
  for (const t of ShapeUtils.triangulateShape(v[0], v.slice(1))) {
    const tri = t.map((i) => [flat[i].x, flat[i].y]);
    if (!tri.some((p) => near(...p))) continue;
    const c0 = Math.floor((Math.min(...tri.map((p) => p[0])) - gx) / CELL);
    const c1 = Math.floor((Math.max(...tri.map((p) => p[0])) - gx) / CELL);
    const r0 = Math.floor((Math.min(...tri.map((p) => p[1])) - gn) / CELL);
    const r1 = Math.floor((Math.max(...tri.map((p) => p[1])) - gn) / CELL);
    for (let c = c0; c <= c1; c++)
      for (let r = r0; r <= r1; r++) {
        const x = gx + c * CELL;
        const n = gn + r * CELL;
        let cell = clip(tri, (p) => p[0] - x);
        cell = clip(cell, (p) => x + CELL - p[0]);
        cell = clip(cell, (p) => p[1] - n);
        cell = clip(cell, (p) => n + CELL - p[1]);
        if (cell.length < 3) continue;
        for (const side of [1, -1]) {
          const half = clip(cell, (p) => side * (CELL - (p[0] - x) - (p[1] - n)));
          if (half.length < 3) continue;
          const pts = half.map((p) => [round(p[0]), round(p[1]), round(ground(...p) + CURB, 3)]);
          for (let i = 1; i + 1 < pts.length; i++) walkTops.push(...pts[0], ...pts[i], ...pts[i + 1]);
        }
      }
  }
  for (const ring of v)
    for (let i = 0; i < ring.length; i++) {
      const a = [ring[i].x, ring[i].y];
      const b = [ring[(i + 1) % ring.length].x, ring[(i + 1) % ring.length].y];
      if (!near(...a)) continue;
      const steps = Math.max(1, Math.ceil(dist(a, b) / 5));
      for (let k = 0; k < steps; k++) {
        const p = lerp(a, b, k / steps);
        const q = lerp(a, b, (k + 1) / steps);
        curbs.push(...p.map((x) => round(x)), round(ground(...p), 3), ...q.map((x) => round(x)), round(ground(...q), 3));
      }
    }
}

const buildings = [...seen].map((i) => {
  const b = footprints[i];
  return {
    base: round(b.base - 3), // below ground, so slopes leave no gap
    ground: round(b.base),
    top: round(b.top),
    rings: b.polys.map(([ring]) => {
      const ccw = ShapeUtils.area(ring.map((q) => new Vector2(...q))) > 0;
      return (ccw ? ring : [...ring].reverse()).flatMap((p) => [round(p[0]), round(p[1])]);
    }),
  };
});

mkdirSync(out, { recursive: true });
const slice = {
  origin: ORIGIN,
  curb: CURB,
  terrain: { x: gx, n: gn, cell: CELL, cols, rows, heights: heights.map((h) => round(h)) },
  path: path.map((p) => p.map((v) => round(v, 3))),
  stops,
  buildings,
  walkTops,
  curbs,
  roads: roads.map((rings) => rings.map((r) => r.flatMap((p) => p.map((v) => round(v, 1))))), // for the minimap
};
writeFileSync(join(out, "slice.json"), JSON.stringify(slice));

// ---------- the sky ----------
// sky.ts answers for five fixed squares; this version answers for any
// direction. Its tail is replaced, and nothing else.
const source = readFileSync(join(root, "recorder/api/src/sky.ts"), "utf8");
const tail = source.indexOf("  const views: [string, number, number][]");
if (tail < 0) throw new Error("recorder/api/src/sky.ts has changed: update the end of walk3d/bake.mjs");
const skySource = `${source.slice(0, tail)}  return {
    sun: sunPos,
    color: (elevation, azimuth) => hex(looking(direction(elevation, azimuth)), adaptation),
    // How much direct sunlight gets through the air, per colour, 0 to 1;
    // null when the sun is down. Clouds aren't counted.
    sunlight: () => {
      const lit = toSun([0, EARTH_R + OBSERVER_H, 0], sun);
      return lit && transmittance(air, lit[0], lit[1], lit[2]);
    },
  };
}
`.replace("): Sky {", ") {").replace('"./sun.ts"', '"./sun.js"');
writeFileSync(join(out, "sky.js"), stripTypeScriptTypes(skySource));
writeFileSync(join(out, "sun.js"), stripTypeScriptTypes(readFileSync(join(root, "recorder/api/src/sun.ts"), "utf8")));

console.log(`${firstStop} to ${lastStop}: ${Math.round(length)} m`);
stops.forEach((s, i) => {
  const run = s.s - (stops[i - 1]?.s ?? 0);
  const time = i ? (s.arrive - stops[i - 1].depart) / 1000 : null;
  console.log(`  ${s.name}: ${Math.round(run)} m${time ? ` at ${(run / time).toFixed(2)} m/s` : ""}, storefront ${s.width.toFixed(1)} m wide`);
});
console.log(`${buildings.length} of ${footprints.length} buildings can be seen; ${(JSON.stringify(slice).length / 1e6).toFixed(1)} MB`);
