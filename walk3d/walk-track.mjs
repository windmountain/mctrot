// A real walk for the 3D view: baked/walks/2026-11-21.json, snapped from GPS.
//
//   node --experimental-strip-types walk-track.mjs
//
// { line: [[x, y, ts, on a sidewalk?]], stops: [{ store, arrive, depart }] },
// in metres on the turned grid; store is its place in city.json's list.
//
// When the trotter went in and out is worked out by stops.js. There were no
// receipts that day; the check-ins say where they'd ordered, as receipts will.
import { mkdirSync, writeFileSync } from "node:fs";
import { clock, dist, doors, ground, kindAt, raw, snap, visits } from "./snap-nov21.mjs";
import { goRound, KIND, settle } from "./snap.js";
import { findStops } from "./stops.js";

const LAST = 25_000; // ms inside at the very end, when nothing says how long
const NEAR = 60_000; // ms either side of a stop, where GPS gets worse
const GOOD = 30; // m of accuracy it takes to be believed there

const over = visits.at(-1).ts; // after the last check-in is standing about
const fixes = raw.filter((f) => f.ts <= over);
const at = doors.map((d) => d.door);
const stops = findStops(fixes, at, visits).map((s) => ({ ...s, depart: s.depart ?? Math.max(over, s.arrive + LAST) }));

// The way between them, from door to door.
const during = (f, s, spare) => f.ts > s.arrive - spare && f.ts < s.depart + spare;
const between = fixes.filter((f) => f.accuracy <= 50 && !stops.some((s) => during(f, s, 0) || (f.accuracy > GOOD && during(f, s, NEAR))));
const atDoor = stops.flatMap((s) => [s.arrive, s.depart].map((ts) => ({ ts, x: at[s.store][0], y: at[s.store][1], sigma: 1, vote: 1, sure: true })));
const line = settle(ground, snap([...between, ...atDoor].sort((a, b) => a.ts - b.ts)).path());
const out = [];
let from = -Infinity;
for (const s of stops) {
  out.push(...line.filter((p) => p[2] > from && p[2] < s.arrive), [...at[s.store], s.arrive], [...at[s.store], s.depart]);
  from = s.depart;
}

const all = goRound(ground, out).map(([x, y, ts]) => [+x.toFixed(2), +y.toFixed(2), Math.round(ts), [KIND.sidewalk, KIND.park, KIND.building].includes(kindAt([x, y])) ? 1 : 0]);
const dir = new URL("baked/walks/", import.meta.url);
mkdirSync(dir, { recursive: true });
const json = JSON.stringify({ line: all, stops: stops.map(({ store, arrive, depart }) => ({ store, arrive, depart })) });
writeFileSync(new URL("2026-11-21.json", dir), json);
const stays = stops.map((s) => (s.depart - s.arrive) / 60_000).sort((a, b) => a - b);
const km = all.reduce((m, p, i) => (i ? m + dist(p, all[i - 1]) : 0), 0) / 1000;
console.log(`${all.length} points, ${km.toFixed(1)} km, ${stops.length} stops, ${clock(all[0][2])} to ${clock(stops.at(-1).depart)}, ${(json.length / 1e3).toFixed(0)} KB; stays ${stays[0].toFixed(1)} to ${stays.at(-1).toFixed(1)} min, ${stays[stays.length >> 1].toFixed(1)} typical`);
