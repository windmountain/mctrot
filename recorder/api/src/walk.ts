// The live 3D walk: the trotter on the sidewalks, and in and out of each
// McDonald's, 20 minutes behind. The walker (src/walker.ts) works it out from
// GPS and orders, a bit at a time, and keeps it; GET /walk gives it out.
//
// By the time a moment is shown, the 20 minutes after it are usually known,
// which is what it takes to tell which side of the street that was, or when
// the trotter came out. What's been kept is never changed: someone has seen
// it. Late news only bends what comes next.
//
// The geometry is the 3D walk's own (../../../walk3d/), in metres on a grid
// turned to Manhattan's streets.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import type { Db } from "./db.ts";
import { meals, orders } from "./orders.ts";
import { feelsBetween, groundBetween, visibilityBetween, windBetween } from "./pavement.ts";
import type { RoutePlan } from "./plan.ts";
import { foodOf, NO_NUTRITION, type Nutrition } from "./receipts/nutrition.ts";
import { WEATHER_POINT } from "./weather.ts";

const MINUTE = 60_000;
export const DELAY = 20 * MINUTE;
const LEAD = 90_000; // of the way to the first McDonald's
const AHEAD = 6 * MINUTE; // of GPS past what's being settled: more changes nothing
const STRIDE = 20 * MINUTE; // the most to settle at once, after an outage
const BREAK = 6 * 60 * MINUTE; // with no order this long, the next begins another walk
const LOST = 90 * MINUTE; // with no McDonald's this long, the walk's over
const LEAST = 20_000; // inside, for a stop learned of late
const EARLY = 30 * MINUTE; // how long before the walk begins its first order may be made

// Jogging, by the phone's own speed: it gives whole m/s, and walking is 1 or
// 2. On Nov 21 the positions alone made five times as much of it, mostly noise.
const JOG = { speed: 3, least: 20_000, gap: 30_000, accuracy: 20 };

type XY = [number, number];
type Fix = { ts: number; x: number; y: number; accuracy: number | null };
type Visit = { store: number; arrive: number; depart: number | null };
type LinePoint = [x: number, y: number, ts: number, curb: number];
type Pin = { ts: number; x: number; y: number };
type Ground = { west: number; north: number; cols: number; rows: number; kind: Uint8Array };

export type WalkMap = {
  ground: Ground;
  stores: { id: string; door: XY }[];
  project(lat: number, lon: number): XY;
  findStops(fixes: Fix[], doors: XY[], orders: { store: number; ts: number }[]): (Visit & { ordered: boolean })[];
  trackOf(ground: Ground, fixes: Fix[], stops: Visit[], doors: XY[], pin: Pin | null): LinePoint[];
};

// code: walk3d/, or its three files. map: recorder/walk-map/.
export async function loadWalkMap(code: string, map: string): Promise<WalkMap> {
  const from = (file: string) => import(pathToFileURL(join(code, file)).href);
  const [{ project }, { findStops }, { trackOf }] = await Promise.all([from("snap.js"), from("stops.js"), from("track.js")]);
  const { stores, ...size } = JSON.parse(readFileSync(join(map, "map.json"), "utf8"));
  return { ground: { ...size, kind: gunzipSync(readFileSync(join(map, "ground.gz"))) }, stores, project, findStops, trackOf };
}

type StopRow = { arrive: number; store_id: string; depart: number | null; away_x: number | null; away_y: number | null };
const lastPoint = (db: Db) => db.prepare("select ts, x, y from walk_line order by ts desc limit 1").get() as Pin | undefined;
const stopRows = (db: Db) => db.prepare("select * from walk_stops order by arrive").all() as StopRow[];

export function clearWalk(db: Db) {
  db.exec("delete from walk_line; delete from walk_stops");
}

// When the walk is over: everything's eaten, or I've said so, or the trotter
// hasn't been to a McDonald's for so long that they must have gone home.
function endOf(db: Db, plan: RoutePlan, start: number, stops: { depart: number | null }[], now: number): number {
  const last = stops.at(-1);
  const out = last ? (last.depart ?? now) : start;
  const eaten = meals(orders(db, plan)).filter((m) => m.eatenAt > start && m.eatenAt <= now);
  const ends = [out + LOST];
  if (plan.stores.length && eaten.length === plan.stores.length) ends.push(Math.max(out, eaten.at(-1)!.eatenAt));
  const said = db.prepare("select max(ended_at) from attempts where ended_at > ?").pluck().get(start) as number | null;
  if (said !== null) ends.push(said);
  return Math.min(...ends);
}

// Settles what can be by `now`. Returns true if there's more to do.
export function stepWalk(db: Db, plan: RoutePlan, map: WalkMap, now: number): boolean {
  const doors = map.stores.map((s) => s.door);
  const at = new Map(map.stores.map((s, i) => [s.id, i]));
  const asked = orders(db, plan).flatMap((o) => (o.storeId !== null && at.has(o.storeId) && o.ts <= now ? [{ store: at.get(o.storeId)!, ts: o.ts }] : []));
  const first = asked.findLast((o, i) => o.ts - (asked[i - 1]?.ts ?? -Infinity) > BREAK);
  if (!first) return false;
  let pin = lastPoint(db) ?? null;
  if (pin && first.ts - DELAY > pin.ts) {
    clearWalk(db);
    pin = null;
  }

  const fixes = (
    db.prepare("select ts, lat, lon, accuracy from points where ts > ? and ts <= ? order by ts").all(first.ts - 60 * MINUTE, now) as {
      ts: number; lat: number; lon: number; accuracy: number | null;
    }[]
  ).map(({ ts, lat, lon, accuracy }) => {
    const [x, y] = map.project(lat, lon);
    return { ts, x, y, accuracy };
  });
  if (!fixes.length) return false;
  const found = map.findStops(fixes, doors, asked.filter((o) => o.ts >= first.ts));

  let stops: Visit[];
  let start: number;
  if (!pin) {
    // It begins on the way to the first McDonald's.
    const i = found.findIndex((s) => s.ordered);
    if (i < 0) return false;
    stops = found.slice(i);
    start = Math.max(fixes[0]!.ts, stops[0]!.arrive - LEAD);
  } else {
    stops = carryOn(found, stopRows(db), map, pin);
    start = db.prepare("select min(ts) from walk_line").pluck().get() as number;
  }

  // Up to where: 20 minutes ago, or the last that's known.
  const kept = stopRows(db);
  const showable = Math.min(now - DELAY, fixes.at(-1)!.ts, endOf(db, plan, start, [...kept, ...stops.filter((s) => s.arrive <= now - DELAY && s.arrive > (kept.at(-1)?.arrive ?? 0))], now));
  const from = pin?.ts ?? start;
  const until = Math.floor(Math.min(showable, from + STRIDE));
  if (until <= from) return false;

  const near = fixes.filter((f) => f.ts > (pin ? pin.ts : start - 2 * MINUTE) && f.ts < until + AHEAD);
  const relevant = stops.filter((s) => s.arrive < until + AHEAD);
  const line = map.trackOf(map.ground, near, relevant.map((s) => (s.depart !== null && s.depart > until + AHEAD ? { ...s, depart: null } : s)), doors, pin);
  const cut = clip(line, from, until);
  db.transaction(() => {
    const keep = db.prepare("insert or ignore into walk_line (ts, x, y, curb) values (?, ?, ?, ?)");
    for (const [x, y, ts, curb] of cut) keep.run(ts, x, y, curb);
    const stop = db.prepare(
      `insert into walk_stops (arrive, store_id, depart, away_x, away_y) values (?, ?, ?, ?, ?)
       on conflict (arrive) do update set depart = excluded.depart,
         away_x = coalesce(excluded.away_x, away_x), away_y = coalesce(excluded.away_y, away_y)`,
    );
    for (const s of relevant) {
      if (s.arrive > until) continue;
      const [dx, dy] = s.depart === null ? [null, null] : leaving(line, s.depart, doors[s.store]!);
      stop.run(s.arrive, map.stores[s.store]!.id, s.depart, dx, dy);
    }
  })();
  return until < Math.floor(showable);
}

// The stops from here on, given those already kept.
function carryOn(found: Visit[], kept: StopRow[], map: WalkMap, pin: Pin): Visit[] {
  const out: Visit[] = [];
  const id = (s: Visit) => map.stores[s.store]!.id;
  const same = (s: Visit, k: StopRow) => id(s) === k.store_id && s.arrive < (k.depart ?? Infinity) + 2 * MINUTE && (s.depart ?? Infinity) > k.arrive - 2 * MINUTE;
  const open = kept.at(-1);
  if (open && (open.depart === null || open.depart > pin.ts)) {
    const now = found.find((s) => same(s, open));
    const depart = now ? now.depart : open.depart ?? pin.ts;
    out.push({ store: map.stores.findIndex((s) => s.id === open.store_id), arrive: open.arrive, depart: depart === null ? null : Math.max(depart, pin.ts + 1000) });
  }
  for (const s of found) {
    if (kept.some((k) => same(s, k))) continue;
    const before = out.at(-1);
    if (before && before.depart === null) break;
    const free = before ? before.depart! + 1000 : pin.ts;
    if (s.arrive > free) out.push(s);
    // Learned of too late to get there on time: go now, if they're still there or only just gone.
    else if ((s.depart ?? Infinity) > pin.ts - MINUTE) {
      const [x, y] = before ? map.stores[before.store]!.door : [pin.x, pin.y];
      const [dx, dy] = map.stores[s.store]!.door;
      const arrive = Math.round(free + 1000 + (Math.hypot(dx - x, dy - y) / 1.5) * 1000);
      out.push({ ...s, arrive, depart: s.depart === null ? null : Math.max(s.depart, arrive + LEAST) });
    }
  }
  return out;
}

// The part of a line after `from`, ending exactly at `until`, in whole ms.
function clip(line: LinePoint[], from: number, until: number): LinePoint[] {
  const out: LinePoint[] = [];
  const put = (x: number, y: number, ts: number, curb: number) => out.push([Math.round(x * 100) / 100, Math.round(y * 100) / 100, ts, curb]);
  for (const [i, p] of line.entries()) {
    const ts = Math.round(p[2]);
    const next = line[i + 1];
    if (ts >= from && ts <= until && ts > (out.at(-1)?.[2] ?? -1)) put(p[0], p[1], ts, p[3]);
    if (next && p[2] < until && next[2] > until) {
      const f = (until - p[2]) / (next[2] - p[2]);
      if (until > (out.at(-1)?.[2] ?? -1)) put(p[0] + (next[0] - p[0]) * f, p[1] + (next[1] - p[1]) * f, until, p[3]);
    }
  }
  // Inside, with no way out known: still there.
  const last = line.at(-1);
  if (last && last[2] < until) put(last[0], last[1], until, last[3]);
  return out;
}

// Which way they go from the door, for the camera to be ready behind them.
function leaving(line: LinePoint[], depart: number, door: XY): [number | null, number | null] {
  const p = line.find((q) => q[2] > depart && Math.hypot(q[0] - door[0], q[1] - door[1]) > 3);
  if (!p) return [null, null];
  const d = Math.hypot(p[0] - door[0], p[1] - door[1]);
  return [(p[0] - door[0]) / d, (p[1] - door[1]) / d];
}

// WMO codes, as the four kinds of weather the 3D walk can draw.
function weatherAt(db: Db, ts: number): "clear" | "cloudy" | "rain" | "snow" | null {
  const w = db.prepare("select weather_code as code, cloud_cover_pct as cloud from weather where observed_at <= ? order by observed_at desc limit 1").get(ts) as
    | { code: number | null; cloud: number | null }
    | undefined;
  if (!w || w.code === null) return null;
  if ((w.code >= 71 && w.code <= 77) || w.code === 85 || w.code === 86) return "snow";
  if (w.code >= 51) return "rain";
  return w.code >= 3 || (w.cloud ?? 0) > 70 ? "cloudy" : "clear";
}

// When the trotter jogged: [from, to] for each stretch. Only these are given
// out, not the speeds.
export function jogsBetween(db: Db, from: number, to: number): [from: number, to: number][] {
  const fixes = db
    .prepare("select ts, speed from points where ts >= ? and ts <= ? and speed is not null and accuracy <= ? order by ts")
    .all(from, to, JOG.accuracy) as { ts: number; speed: number }[];
  const out: [number, number][] = [];
  let open: [number, number] | null = null;
  fixes.forEach(({ ts }, i) => {
    // The middle one of five, so that one odd reading changes nothing.
    const around = fixes.slice(Math.max(0, i - 2), i + 3).map((f) => f.speed).sort((a, b) => a - b);
    const jogging = around[around.length >> 1]! >= JOG.speed;
    if (open && (!jogging || ts - open[1] > JOG.gap)) open = null;
    if (!jogging) return;
    if (open) open[1] = ts;
    else out.push((open = [ts, ts]));
  });
  return out.filter(([a, b]) => b - a >= JOG.least);
}

// The walk's orders, and what became of them, as known at `to`. Not their
// ids (a receipt's is its email's), nor what they cost.
function ordersShown(db: Db, plan: RoutePlan, look: Nutrition, from: number, to: number) {
  return orders(db, plan)
    .filter((o) => o.storeId !== null && o.ts >= from && o.ts <= to)
    .map((o) => ({
      storeId: o.storeId!,
      at: o.ts,
      items: foodOf(o.items, look).map(({ name, qty, nutrition }) => ({ name, qty, calories: nutrition?.calories ?? null })),
      answer: o.answeredAt !== null && o.answeredAt <= to ? { eaten: o.eaten!, at: o.answeredAt } : null,
    }));
}

// What the page gets: the line after `after`, and all the stops so far.
// Nothing here is from the last 20 minutes, but for the weather, and when the
// trotter leaves the McDonald's they're in, which the camera needs to know.
export function walkSince(db: Db, plan: RoutePlan, after: number, now: number, look: Nutrition = NO_NUTRITION) {
  const { start, until } = db.prepare("select min(ts) as start, max(ts) as until from walk_line").get() as { start: number | null; until: number | null };
  const stops = stopRows(db);
  const base = { now, delay: DELAY, total: plan.stores.length, names: plan.stores.map(({ id, name }) => ({ id, name })) };
  if (start === null || until === null) return { ...base, start, until, over: false, line: [], stops: [], eaten: [], weather: weatherAt(db, now - DELAY), ground: [], wind: [], visibility: [], feels: [], orders: [], jogs: [] };
  const known = Math.max(until, now - DELAY); // someone may have eaten the last one after the walk's last step
  return {
    ...base,
    start,
    until,
    over: until >= Math.floor(endOf(db, plan, start, stops, now)),
    line: db.prepare("select x, y, ts, curb from walk_line where ts > ? order by ts").raw().all(after) as LinePoint[],
    stops: stops.map((s) => ({ storeId: s.store_id, arrive: s.arrive, depart: s.depart, away: s.away_x === null ? null : [s.away_x, s.away_y] })),
    eaten: meals(orders(db, plan)).filter((m) => m.eatenAt > start && m.eatenAt <= known).map(({ storeId, eatenAt }) => ({ storeId, eatenAt })),
    orders: ordersShown(db, plan, look, start - EARLY, known),
    jogs: jogsBetween(db, start, until),
    weather: weatherAt(db, until),
    // As far as now, so the page can go smoothly to the next reading: the
    // weather says nothing of where anyone is.
    ground: groundBetween(db, start, Math.min(now, until + DELAY), WEATHER_POINT),
    wind: windBetween(db, start, Math.min(now, until + DELAY)),
    visibility: visibilityBetween(db, start, Math.min(now, until + DELAY)),
    feels: feelsBetween(db, start, Math.min(now, until + DELAY)),
  };
}
