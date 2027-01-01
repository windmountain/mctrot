// How wet, or white, the pavement is: rain, snow, sun and wind, worked into
// mm of water lying on it. The live 3D walk (src/walk.ts) shows it.
//
// Two buckets for each surface, water and snow (as the water it would melt
// to). Rain fills the first; what doesn't fit in the pavement's pits runs off,
// and the rest dries by Penman's equation. Snow that lands on cold ground
// fills the second, which melts into the first.
//
// Streets are never plowed and sidewalks are never shoveled. The pavement's
// own temperature is a guess, from the air's and the sun.
import type { Db } from "./db.ts";
import { sunPosition } from "./sun.ts";

// What each weather fetch (src/weather.ts) also asks for: the two days before,
// by the hour, as the pavement may be wet already. Kept in the raw column.
export const BEFORE = ["temperature_2m", "relative_humidity_2m", "precipitation", "weather_code", "cloud_cover", "wind_speed_10m"] as const;
export const BEFORE_HOURS = 48;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const STEP = 5 * MINUTE;

// ts: when it was read. over: the ms before that its rain fell in.
export type Reading = {
  ts: number;
  over: number;
  tempC: number | null;
  humidityPct: number | null;
  windMs: number | null;
  cloudPct: number | null;
  code: number | null; // WMO
  mm: number | null; // rain, or snow as water
};
export type Lying = { water: number; snow: number }; // mm
export type Pavement = { road: Lying; walk: Lying };

// pits: mm it holds before any runs off. clings: mm below which it dries ever
// slower, out of the pores. warm: °C over the air.
export const SURFACES = {
  road: { pits: 1, clings: 0.12, warm: 1.5 }, // asphalt
  walk: { pits: 1, clings: 0.3, warm: 0.5 }, // concrete
};
const DRAINS = 6 * MINUTE; // for all but a third of the extra to run off
const SKY_SEEN = 0.45; // the share of sun and sky that gets down between buildings
const STREET_WIND = 0.5; // of the wind above the roofs

export const isSnow = (code: number | null) => code !== null && ((code >= 71 && code <= 77) || code === 85 || code === 86);

// W/m² on flat ground, sun and sky together.
export function sunshine(elevation: number, cloudPct: number) {
  const clear = Math.max(0, 910 * Math.sin((elevation * Math.PI) / 180) - 30);
  return clear * (1 - 0.75 * (cloudPct / 100) ** 3.4);
}

// Penman: mm of open water an hour. sun: W/m², wind: m/s.
export function drying(tempC: number, humidityPct: number, wind: number, sun: number, cloudPct: number) {
  const full = 0.6108 * Math.exp((17.27 * tempC) / (tempC + 237.3)); // kPa
  const slope = (4098 * full) / (tempC + 237.3) ** 2;
  const GAMMA = 0.066; // kPa/°C
  const lost = 60 * (1 - 0.8 * (cloudPct / 100)) * SKY_SEEN; // W/m², glowing away to the sky
  const net = Math.max(0, 0.9 * sun - lost) * 0.0864; // MJ/m² a day
  const air = 6.43 * (1 + 0.536 * wind) * full * (1 - Math.min(100, humidityPct) / 100);
  return Math.max(0, (slope * net + GAMMA * air) / (2.45 * (slope + GAMMA))) / 24;
}

// What's lying there, `hours` later.
function settle(was: Lying, kind: keyof typeof SURFACES, r: Required<Reading>, sun: number, hours: number): Lying {
  const { pits, clings, warm } = SURFACES[kind];
  const [temp, cloud] = [r.tempC ?? 10, r.cloudPct ?? 50];
  const ground = temp + warm + sun * 0.01;
  const rate = ((r.mm ?? 0) * HOUR) / r.over; // mm/h
  // Snow all sticks a little below freezing, and none does a little above.
  const sticks = isSnow(r.code) ? Math.min(1, Math.max(0, (1.5 - ground) / 2)) : 0;
  let snow = was.snow + rate * sticks * hours;
  let water = was.water + rate * (1 - sticks) * hours;
  const melts = Math.min(snow, (0.2 * Math.max(0, ground) + (ground > 0 ? 0.1 * rate * (1 - sticks) : 0)) * hours);
  snow -= melts;
  water += melts;
  if (water > pits) water = pits + (water - pits) * Math.exp((-hours * HOUR) / DRAINS);
  // Under snow, nothing dries.
  const dries = drying(temp, r.humidityPct ?? 70, (r.windMs ?? 2) * STREET_WIND, sun, cloud) * Math.max(0, 1 - snow);
  water -= Math.min(water, dries * Math.min(1, water / clings + 0.05) * hours);
  return { water, snow };
}

// The pavement at each reading, starting dry. readings: oldest first.
export function pavementOver(readings: Reading[], lat: number, lon: number): (Pavement & { ts: number })[] {
  let now: Pavement = { road: { water: 0, snow: 0 }, walk: { water: 0, snow: 0 } };
  let last = readings.length ? readings[0]!.ts - readings[0]!.over : 0;
  return readings.map((r) => {
    // A gap in the readings had this one's weather, back to the last one.
    const steps = Math.max(1, Math.ceil((r.ts - last) / STEP));
    const each = (r.ts - last) / steps;
    for (let i = 0; i < steps; i++) {
      const sun = SKY_SEEN * sunshine(sunPosition(last + (i + 0.5) * each, lat, lon).elevation, r.cloudPct ?? 50);
      const one = (kind: keyof Pavement) => settle(now[kind], kind, r, sun, each / HOUR);
      now = { road: one("road"), walk: one("walk") };
    }
    last = r.ts;
    return { ts: r.ts, ...now };
  });
}

const celsius = (f: number | null) => (f === null ? null : ((f - 32) * 5) / 9);
const metres = (mph: number | null) => (mph === null ? null : mph * 0.44704);
const millimetres = (inches: number | null) => (inches === null ? null : inches * 25.4);

// Every reading in the two days before `from`, and up to `to`, oldest first.
// Before the recorder's own first one, the hourly ones that came with it.
export function readingsBetween(db: Db, from: number, to: number): Reading[] {
  const rows = db
    .prepare(
      `select observed_at as ts, temperature_f as f, humidity_pct as humidity, precipitation_in as inches, weather_code as code,
         cloud_cover_pct as cloud, wind_mph as mph, max(fetched_at) as fetched
       from weather where observed_at > ? and observed_at <= ? and fetched_at <= ? group by observed_at order by observed_at`,
    )
    .all(from - BEFORE_HOURS * HOUR, to, to) as { ts: number; f: number | null; humidity: number | null; inches: number | null; code: number | null; cloud: number | null; mph: number | null; fetched: number }[];
  if (!rows.length) return [];
  const own = rows.map((r): Reading => ({
    ts: r.ts, over: 15 * 60_000, tempC: celsius(r.f), humidityPct: r.humidity, windMs: metres(r.mph), cloudPct: r.cloud, code: r.code, mm: millimetres(r.inches),
  }));
  let hourly: Record<string, unknown> = {};
  try {
    const { raw } = db.prepare("select raw from weather where fetched_at = ?").get(rows[0]!.fetched) as { raw: string };
    hourly = (JSON.parse(raw) as { hourly?: Record<string, unknown> }).hourly ?? {};
  } catch {
    // Without it, the pavement starts out dry.
  }
  const list = (k: string) => (Array.isArray(hourly[k]) ? (hourly[k] as unknown[]) : []);
  const at = (k: (typeof BEFORE)[number], i: number) => (typeof list(k)[i] === "number" ? (list(k)[i] as number) : null);
  const before = list("time").flatMap((time, i): Reading[] =>
    typeof time !== "number" || time * 1000 >= own[0]!.ts ? [] : [{
      ts: time * 1000, over: HOUR, tempC: celsius(at("temperature_2m", i)), humidityPct: at("relative_humidity_2m", i), windMs: metres(at("wind_speed_10m", i)),
      cloudPct: at("cloud_cover", i), code: at("weather_code", i), mm: millimetres(at("precipitation", i)),
    }]);
  return [...before, ...own];
}

// One thing from the readings all through the walk, where it was given: [ts,
// ...]. The first is from before `from`, if there is one.
function listed<T extends number[]>(db: Db, columns: string, from: number, to: number): [ts: number, ...T][] {
  const all = db
    .prepare(
      `select observed_at as ts, ${columns}, max(fetched_at) from weather
       where observed_at > ? and observed_at <= ? and fetched_at <= ? group by observed_at order by observed_at`,
    )
    .all(from - 6 * HOUR, to, to)
    .map((r) => Object.values(r as Record<string, number | null>).slice(0, -1))
    .filter((r) => r.every((v) => typeof v === "number")) as [number, ...T][];
  return all.slice(Math.max(0, all.findLastIndex((r) => r[0] <= from)));
}
// The wind, above the roofs: m/s, and the degrees it's from.
export const windBetween = (db: Db, from: number, to: number) =>
  listed<[speed: number, from: number]>(db, "round(wind_mph * 0.44704, 2), wind_from_deg", from, to);
// How far anyone could see, m. Open-Meteo gives it in feet, as asked for the rest.
export const visibilityBetween = (db: Db, from: number, to: number) =>
  listed<[metres: number]>(db, "round(json_extract(raw, '$.current.visibility') * 0.3048)", from, to);

// The temperature, and what it feels like, °F.
export const feelsBetween = (db: Db, from: number, to: number) =>
  listed<[temperatureF: number, feelsLikeF: number]>(db, "temperature_f, feels_like_f", from, to);

// How wet and how white the pavement was, all through the walk, in mm: [ts,
// road's water, its snow, sidewalk's water, its snow]. The first is from
// before `from`, if there is one. It's worked out afresh each time.
export type GroundPoint = [ts: number, roadWater: number, roadSnow: number, walkWater: number, walkSnow: number];
export function groundBetween(db: Db, from: number, to: number, { lat, lon }: { lat: number; lon: number }): GroundPoint[] {
  const all = pavementOver(readingsBetween(db, from, to), lat, lon);
  const mm = (v: number) => Math.round(v * 1000) / 1000;
  const first = Math.max(0, all.findLastIndex((p) => p.ts <= from));
  return all.slice(first).map(({ ts, road, walk }) => [ts, mm(road.water), mm(road.snow), mm(walk.water), mm(walk.snow)]);
}
