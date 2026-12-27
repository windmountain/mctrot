// The planned walk for the 3D view, from the simulator's GPX:
// baked/walks/<its day>.json, like walk-track.mjs's for a real one.
//
//   node planned-walk.mjs [route.gpx]      default ../recorder/route-plan.gpx
//
// Needs baked/walkable.bin (walkable.mjs) and baked/island/ (island.mjs).
//
// { planned: true, line: [[x, y, ts, on a sidewalk?]], stops: [{ store, name,
// arrive, depart }] }, in metres on the turned grid; store is its place in
// city.json's list.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createSnapper, goRound, KIND, project, settle } from "./snap.js";

const EVERY = 25; // m between the places it's led through
const WIDE = 5; // m: how far to look for the middle of the sidewalk
const PULL = 0.02; // how hard to be drawn there
const LEAD = 60; // m of the walk before the first door, to see it from outside
const PACE = 1.5; // m/s, up to the first door

const here = (p) => new URL(p, import.meta.url);
const ground = { ...JSON.parse(readFileSync(here("baked/walkable.json"), "utf8")), kind: readFileSync(here("baked/walkable.bin")) };
const doors = JSON.parse(readFileSync(here("baked/island/city.json"), "utf8")).stores;
const gpx = readFileSync(process.argv[2] ?? here("../recorder/route-plan.gpx"), "utf8");
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const text = (s, tag) => s.match(new RegExp(`<${tag}>([^<]*)</${tag}>`))?.[1]
  .replace(/&(apos|quot|lt|gt|amp);/g, (_, e) => ({ apos: "'", quot: '"', lt: "<", gt: ">", amp: "&" })[e]);
const placed = (s) => project(...["lat", "lon"].map((k) => Number(s.match(new RegExp(`${k}="([^"]+)"`))[1])));

const stops = [...gpx.matchAll(/<wpt [\s\S]*?<\/wpt>/g)].map(([w]) => {
  const id = text(w, "mctrot:mcdId");
  const store = doors.findIndex((d) => d.id === id);
  if (store < 0) throw new Error(`${text(w, "name")}: store ${id} isn't on the island. Has it been baked since run-all?`);
  return { store, name: text(w, "name"), arrive: Date.parse(text(w, "mctrot:arrive")), depart: Date.parse(text(w, "mctrot:depart")), door: doors[store].door.map((v) => v / 100) };
});
const track = [...gpx.matchAll(/<trkpt [^>]*>/g)].map(([p]) => placed(p));

// ---------- where each stop falls along the track ----------
// It passes some places twice, so all the stops are matched at once: in
// order, as close as possible overall.
const cum = [0];
for (let i = 1; i < track.length; i++) cum.push(cum[i - 1] + dist(track[i - 1], track[i]));
const pointAt = (s) => {
  const i = Math.max(1, cum.findIndex((c) => c >= s));
  return lerp(track[i - 1], track[i], (s - cum[i - 1]) / (cum[i] - cum[i - 1] || 1));
};
const STEP = 5;
const places = Array.from({ length: Math.floor(cum.at(-1) / STEP) + 1 }, (_, i) => pointAt(i * STEP));
let total = new Float64Array(places.length); // best so far, with the last stop at or before here
const picks = stops.map((s) => {
  const next = new Float64Array(places.length);
  const pick = new Int32Array(places.length);
  places.forEach((p, i) => {
    const cost = total[i] + dist(p, s.door) ** 2;
    const better = i === 0 || cost < next[i - 1];
    next[i] = better ? cost : next[i - 1];
    pick[i] = better ? i : pick[i - 1];
  });
  total = next;
  return pick;
});
for (let k = stops.length - 1, i = places.length - 1; k >= 0; k--) stops[k].along = (i = picks[k][i]) * STEP;

// ---------- on the sidewalks, from door to door ----------
// ts is the order here, not the time: which leg, and how far through it.
const LEG = 1_000_000;
const snapper = createSnapper(ground);
stops.forEach((s, k) => {
  snapper.add({ ts: k * LEG, x: s.door[0], y: s.door[1], sigma: 1, vote: 1, sure: true });
  const next = stops[k + 1];
  if (!next) return;
  const n = Math.max(1, Math.round((next.along - s.along) / EVERY));
  // The simulator only gets as near a door as its network does: past the end
  // of that, it's straight to the door, not up to where the network stops.
  const free = [s, next].map((v) => 1.5 * dist(pointAt(v.along), v.door) + 10);
  for (let i = 1; i < n; i++) {
    const m = ((next.along - s.along) * i) / n;
    if (m < free[0] || next.along - s.along - m < free[1]) continue;
    const [x, y] = pointAt(s.along + m);
    snapper.add({ ts: (k + i / n) * LEG, x, y, sigma: 15, vote: 1 });
  }
});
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
const line = settle(ground, steps, { pull: PULL });

// ---------- in time ----------
const out = [];
const push = (p, ts) => out.push([+p[0].toFixed(2), +p[1].toFixed(2), Math.round(ts), [KIND.sidewalk, KIND.park, KIND.building].includes(kindAt(p)) ? 1 : 0]);
const paces = [];
stops.forEach((s, k) => {
  push(s.door, s.arrive);
  push(s.door, s.depart);
  const next = stops[k + 1];
  if (!next) return;
  const leg = goRound(ground, [[...s.door, k * LEG], ...line.filter((p) => p[2] > k * LEG && p[2] < (k + 1) * LEG), [...next.door, (k + 1) * LEG]]);
  const far = [0];
  for (let i = 1; i < leg.length; i++) far.push(far[i - 1] + dist(leg[i - 1], leg[i]));
  const seconds = (next.arrive - s.depart) / 1000;
  paces.push([far.at(-1) / seconds, `${s.name} to ${next.name}`, far.at(-1), next.along - s.along]);
  for (let i = 1; i < leg.length - 1; i++) push(leg[i], s.depart + (seconds * 1000 * far[i]) / far.at(-1));
});
// Up to the first door, the way it's about to leave.
const lead = [];
for (let i = 2, m = 0; i < out.length && m < LEAD; i++) {
  m += dist(out[i - 1], out[i]);
  if (m > 0) lead.push([out[i][0], out[i][1], Math.round(stops[0].arrive - (m / PACE) * 1000), out[i][3]]);
}
out.unshift(...lead.reverse());

const day = new Date(stops[0].arrive).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
mkdirSync(here("baked/walks/"), { recursive: true });
const json = JSON.stringify({ planned: true, line: out, stops: stops.map(({ store, name, arrive, depart }) => ({ store, name, arrive, depart })) });
writeFileSync(here(`baked/walks/${day}.json`), json);
const km = (v) => (v / 1000).toFixed(1);
paces.sort((a, b) => a[0] - b[0]);
const show = ([v, name, m, plan]) => `${v.toFixed(2)} m/s ${name} (${Math.round(m)} m, planned ${Math.round(plan)})`;
console.log(`${day}: ${stops.length} stops, ${km(paces.reduce((a, p) => a + p[2], 0))} km (planned ${km(cum.at(-1))}), ${out.length} points, ${(json.length / 1e3).toFixed(0)} KB`);
console.log(`  slowest ${show(paces[0])}\n  typical ${paces[paces.length >> 1][0].toFixed(2)} m/s\n  fastest ${paces.slice(-3).reverse().map(show).join("\n          ")}`);
