// A real walk for the 3D view: baked/walks/2026-11-21.json, snapped from GPS.
//
//   node --experimental-strip-types walk-track.mjs
//
// { line: [[x, y, ts, on a sidewalk?]], stops: [{ store, arrive, depart }] },
// in metres on the turned grid; store is its place in city.json's list.
import { mkdirSync, writeFileSync } from "node:fs";
import { clock, dist, fixesWith, ground, kindAt, snap, visits } from "./snap-nov21.mjs";
import { goRound, KIND, settle } from "./snap.js";

const STAY = 25; // m from the door that still counts as being there
const STROLL = 1.3; // m/s, to and from the door
const LEAST = 25_000; // ms a stop lasts at least: in, and out again
const MOST = 12 * 60_000;

const line = settle(ground, snap(fixesWith(true)).path());
const out = [];
const stops = [];
let i = 0;
for (const v of visits) {
  const door = [v.x, v.y];
  const near = (p) => dist(p, door) < STAY;
  const tap = line.findIndex((p) => p[2] >= v.ts);
  let [a, b] = [tap, tap];
  while (a > i && near(line[a - 1]) && v.ts - line[a - 1][2] < MOST) a--;
  while (b + 1 < line.length && near(line[b + 1]) && line[b + 1][2] - v.ts < MOST) b++;
  // Of that, the time spent about as near the door as it ever got.
  const ds = line.slice(a, b + 1).map((p) => dist(p, door));
  const about = Math.min(...ds) + 6;
  const first = a + ds.findIndex((d) => d <= about);
  const last = a + ds.findLastIndex((d) => d <= about);
  let arrive = Math.min(v.ts, line[first][2] + (dist(line[first], door) / STROLL) * 1000);
  let depart = Math.max(v.ts, line[last][2] - (dist(line[last], door) / STROLL) * 1000);
  if (depart - arrive < LEAST) [arrive, depart] = [v.ts - LEAST / 2, v.ts + LEAST / 2];
  arrive = Math.max(arrive, (stops.at(-1)?.depart ?? 0) + 1000);
  while (i < line.length && line[i][2] < arrive && i <= first) out.push(line[i++]);
  out.push([...door, arrive], [...door, depart]);
  stops.push({ store: v.store, arrive: Math.round(arrive), depart: Math.round(depart) });
  i = Math.max(i, last);
  while (i < line.length && line[i][2] <= depart) i++;
}
// The walk is over at the last check-in: what comes after is standing about.
const all = goRound(ground, out).map(([x, y, ts]) => [+x.toFixed(2), +y.toFixed(2), Math.round(ts), [KIND.sidewalk, KIND.park, KIND.building].includes(kindAt([x, y])) ? 1 : 0]);
const dir = new URL("baked/walks/", import.meta.url);
mkdirSync(dir, { recursive: true });
const json = JSON.stringify({ line: all, stops });
writeFileSync(new URL("2026-11-21.json", dir), json);
const stays = stops.map((s) => (s.depart - s.arrive) / 60_000).sort((a, b) => a - b);
console.log(`${all.length} points, ${stops.length} stops, ${clock(all[0][2])} to ${clock(stops.at(-1).depart)}, ${(json.length / 1e3).toFixed(0)} KB; stays ${stays[0].toFixed(1)} to ${stays.at(-1).toFixed(1)} min, ${stays[stays.length >> 1].toFixed(1)} typical`);
