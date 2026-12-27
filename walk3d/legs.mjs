// The walk between every two McDonald's, on the sidewalks, from door to door:
// baked/legs/<store>-<store>.json, one for each leg in the simulator's own
// website/geo/route-legs.json. route.js joins them into a walk.
//
// And baked/legs/starts.json, the ways up to each one's door from either side
// along its sidewalk, for the walk to begin with: { store: [leg, leg] }, each
// from the door out.
//
//   node legs.mjs               after walkable.mjs and island.mjs
//   node legs.mjs starts        only the starts (seconds)
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { packLeg } from "./route.js";
import { createSnapper, goRound, KIND, project, settle } from "./snap.js";

const EVERY = 25; // m between the places it's led through
const WIDE = 5; // m: how far to look for the middle of the sidewalk
const PULL = 0.02; // how hard to be drawn there
const TRUE = 0.1; // m: how far a leg may be from where it was, for having fewer points

const here = (p) => new URL(p, import.meta.url);
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const length = (line) => line.reduce((m, p, i) => (i ? m + dist(line[i - 1], p) : 0), 0);

// Google's encoded polyline, as website/src/Polyline.elm reads it.
function polyline(text) {
  const out = [];
  let [i, at] = [0, [0, 0]];
  while (i < text.length)
    for (const k of [0, 1]) {
      let [v, shift, c] = [0, 0, 0];
      do (c = text.charCodeAt(i++) - 63), (v |= (c & 31) << shift), (shift += 5);
      while (c >= 32);
      at[k] += v & 1 ? ~(v >> 1) : v >> 1;
      if (k) out.push(project(at[0] / 1e5, at[1] / 1e5));
    }
  return out;
}

// The fewest of these points that stay within TRUE of all of them, keeping
// each one where it steps on or off the sidewalk.
function thin(points) {
  const keep = new Set([0, points.length - 1]);
  points.forEach((p, i) => i && p[2] !== points[i - 1][2] && keep.add(i - 1).add(i));
  const ends = [...keep].sort((a, b) => a - b);
  const todo = ends.slice(1).map((b, i) => [ends[i], b]);
  while (todo.length) {
    const [a, b] = todo.pop();
    const [p, q] = [points[a], points[b]];
    let [worst, at] = [TRUE, -1];
    for (let i = a + 1; i < b; i++) {
      const t = ((points[i][0] - p[0]) * (q[0] - p[0]) + (points[i][1] - p[1]) * (q[1] - p[1])) / (dist(p, q) ** 2 || 1);
      const off = dist(points[i], lerp(p, q, Math.max(0, Math.min(1, t))));
      if (off > worst) [worst, at] = [off, i];
    }
    if (at >= 0) keep.add(at), todo.push([a, at], [at, b]);
  }
  return points.filter((_, i) => keep.has(i));
}

// The ways off from a store's door along its sidewalk, one each side: about
// 60 m, to the nearest spot to that with sidewalk all round it. Where a side
// has none, it's whichever way is clear and farthest from the other: over the
// street, say, or round the corner.
function waysUp(ground, { door, normal: [nx, ny] }) {
  const kindAt = (x, y) => ground.kind[Math.floor(ground.north - y) * ground.cols + Math.floor(x - ground.west)];
  const from = door.map((v) => v / 100);
  const wayTo = ([x, y]) => {
    if (![-1, 0, 1].every((i) => [-1, 0, 1].every((j) => kindAt(x + i, y + j) === KIND.sidewalk))) return null;
    const way = walkLeg(ground, [from, [x, y]], from, [x, y]);
    return length(way) < 1.25 * dist(from, [x, y]) ? way : null; // not round the block
  };
  const firstOf = (spots) => {
    for (const spot of spots) {
      const way = wayTo(spot);
      if (way) return [way];
    }
    return [];
  };
  const near = [];
  for (let along = 45; along <= 75; along++) for (let out = -8; out <= 8; out++) near.push([along, out]);
  near.sort((a, b) => Math.abs(a[0] - 60) + 2 * Math.abs(a[1]) - Math.abs(b[0] - 60) - 2 * Math.abs(b[1]));
  const ways = [1, -1].flatMap((side) => firstOf(near.map(([along, out]) => [from[0] - ny * side * along + nx * out, from[1] + nx * side * along + ny * out])));
  if (ways.length !== 1) return ways;
  const other = ways[0].at(-1);
  const round = [];
  for (let turn = 0; turn < 360; turn += 3) for (const m of [50, 60, 70]) round.push([from[0] + m * Math.cos((turn * Math.PI) / 180), from[1] + m * Math.sin((turn * Math.PI) / 180)]);
  return [...ways, ...firstOf(round.sort((a, b) => dist(b, other) - dist(a, other)))];
}

// track: the simulator's line. from, to: the doors. All in metres.
function walkLeg(ground, track, from, to) {
  const cum = [0];
  for (let i = 1; i < track.length; i++) cum.push(cum[i - 1] + dist(track[i - 1], track[i]));
  const all = cum.at(-1);
  const pointAt = (s) => {
    const i = Math.max(1, cum.findIndex((c) => c >= s));
    return lerp(track[i - 1], track[i], (s - cum[i - 1]) / (cum[i] - cum[i - 1] || 1));
  };
  const snapper = createSnapper(ground);
  const sure = ([x, y], ts) => snapper.add({ ts, x, y, sigma: 1, vote: 1, sure: true });
  sure(from, 0);
  const n = Math.max(1, Math.round(all / EVERY));
  // The simulator only gets as near a door as its network does: past the end
  // of that, it's straight to the door, not up to where the network stops.
  const free = [[track[0], from], [track.at(-1), to]].map(([p, door]) => 1.5 * dist(p, door) + 10);
  for (let i = 1; i < n; i++) {
    const m = (all * i) / n;
    if (m < free[0] || all - m < free[1]) continue;
    const [x, y] = pointAt(m);
    snapper.add({ ts: i / n, x, y, sigma: 15, vote: 1 });
  }
  sure(to, 1);
  // The simulator's line runs near the curb. Smoothing draws the walk toward
  // its fixes, so move those to the middle of whatever sidewalk they're on.
  const kindAt = ([x, y]) => ground.kind[Math.floor(ground.north - y) * ground.cols + Math.floor(x - ground.west)];
  function middle(p) {
    if (kindAt(p) !== KIND.sidewalk) return p;
    for (let pass = 0; pass < 4; pass++) {
      let [n, x, y] = [0, 0, 0];
      for (let i = -WIDE; i <= WIDE; i++)
        for (let j = -WIDE; j <= WIDE; j++) {
          const q = [Math.floor(p[0]) + i + 0.5, Math.floor(p[1]) + j + 0.5];
          if (dist(q, p) <= WIDE && kindAt(q) === KIND.sidewalk) n++, (x += q[0]), (y += q[1]);
        }
      if (!n) return p;
      p = [x / n, y / n];
    }
    return p;
  }
  const steps = snapper.path().map(({ fix, points }) => {
    const [x, y] = fix.sure ? [fix.x, fix.y] : middle(points.at(-1));
    return { fix: { ...fix, x, y }, points };
  });
  const line = settle(ground, steps, { pull: PULL }).filter((p) => p[2] > 0 && p[2] < 1);
  return goRound(ground, [[...from, 0], ...line, [...to, 1]])
    .map((p) => [p[0], p[1], [KIND.sidewalk, KIND.park, KIND.building].includes(kindAt(p)) ? 1 : 0])
    .map((p, i, { length: n }) => (i && i < n - 1 ? p : [p[0], p[1], 1])); // a door is on the sidewalk
}

if (!isMainThread) {
  const { ground, tracks, doors, out } = workerData;
  parentPort.on("message", (key) => {
    const [a, b] = key.split("-");
    const track = polyline(tracks[key]);
    const points = thin(walkLeg(ground, track, doors[a], doors[b]));
    const json = JSON.stringify(packLeg(points));
    writeFileSync(new URL(`${key}.json`, out), json);
    parentPort.postMessage({ key, bytes: json.length, m: length(points), planned: length([doors[a], ...track, doors[b]]) });
  });
} else {
  const began = Date.now();
  const file = readFileSync(here("baked/walkable.bin"));
  const kind = new Uint8Array(new SharedArrayBuffer(file.length)); // one copy between them
  kind.set(file);
  const ground = { ...JSON.parse(readFileSync(here("baked/walkable.json"), "utf8")), kind };
  const tracks = JSON.parse(readFileSync(here("../website/geo/route-legs.json"), "utf8"));
  const { stores } = JSON.parse(readFileSync(here("baked/island/city.json"), "utf8"));
  const doors = Object.fromEntries(stores.map((s) => [s.id, s.door.map((v) => v / 100)]));
  const keys = Object.keys(tracks);
  const missing = [...new Set(keys.flatMap((k) => k.split("-")))].filter((id) => !doors[id]);
  if (missing.length) throw new Error(`The island has no store ${missing.join(", ")}: run node island.mjs first`);

  const starts = JSON.stringify(Object.fromEntries(stores.map((s) => {
    const ways = waysUp(ground, s);
    if (ways.length < 2) console.log(`  ${s.name} can only be walked up to from ${ways.length} side`);
    return [s.id, ways.map((way) => packLeg(thin(way)))];
  })));
  if (process.argv[2] === "starts") {
    writeFileSync(here("baked/legs/starts.json"), starts);
    process.exit();
  }

  // Made to one side, so a bake that fails leaves the last one whole.
  const out = here("baked/legs.new/");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const done = [];
  const todo = [...keys];
  await Promise.all(Array.from({ length: Math.max(1, availableParallelism() - 2) }, () => new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { ground, tracks, doors, out: out.href } });
    const next = () => (todo.length ? worker.postMessage(todo.pop()) : worker.terminate().then(resolve));
    worker.on("message", (leg) => (done.push(leg), next()));
    worker.on("error", reject);
    next();
  })));
  if (readdirSync(out).length !== keys.length) throw new Error("some legs weren't made");
  writeFileSync(new URL("starts.json", out), starts);
  rmSync(here("baked/legs/"), { recursive: true, force: true });
  renameSync(out, here("baked/legs/"));
  const sum = (f) => done.reduce((s, d) => s + f(d), 0);
  done.sort((a, b) => b.m / b.planned - a.m / a.planned);
  console.log(`${done.length} legs, ${(sum((d) => d.m) / 1000).toFixed(0)} km (planned ${(sum((d) => d.planned) / 1000).toFixed(0)}), ${(sum((d) => d.bytes) / 1e6).toFixed(1)} MB, ${((Date.now() - began) / 1000).toFixed(0)} s`);
  for (const d of done.slice(0, 5)) console.log(`  ${d.key}: ${Math.round(d.m)} m, planned ${Math.round(d.planned)}`);
}
