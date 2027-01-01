// Plays November 21 back through the recorder, as it came in, for trying the
// live 3D walk without a walk: rehearse-walk in devenv.nix. From recorder/:
//
//   node tools/rehearse-walk.ts [time it is, New York, e.g. 8:30] [port] [page's address]
//
// Everything is in memory: the recorder's own code, with a clock that says
// it's November 21. There were no receipts that day, so each check-in stands
// for an order made 3 minutes before it and eaten 4 minutes after, with a
// made-up receipt (example-orders.ts): not what was really eaten.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApp } from "../api/src/app.ts";
import { openDb } from "../api/src/db.ts";
import { logMailer } from "../api/src/guests/mail.ts";
import { recordAnswer } from "../api/src/orders.ts";
import type { RoutePlan } from "../api/src/plan.ts";
import { loadNutrition } from "../api/src/receipts/nutrition.ts";
import { insertParsed } from "../api/src/receipts/store.ts";
import { saveWeather } from "../api/src/weather.ts";
import { DELAY, loadWalkMap, stepWalk } from "../api/src/walk.ts";
import { matchVisits, positionAt } from "../export/visits.ts";
import { exampleReceipt } from "./example-orders.ts";

const MINUTE = 60_000;
const here = (p: string) => new URL(p, import.meta.url).pathname;
const read = (p: string) => JSON.parse(readFileSync(here(`../export/zach-rose/2026-11-21/${p}`), "utf8"));

export const plan: RoutePlan = read("route-plan.json");
export const loadMap = () => loadWalkMap(here("../../walk3d/"), here("../walk-map/"));

// The day, ready to be played: until(now) puts in all that had come by then.
export function novemberDay() {
  const recorded = read("recorded.json");
  type Row = [ts: number, lat: number, lon: number, accuracy: number | null, received: number];
  const points = recorded.points as Row[];
  const { db } = openDb(":memory:");
  const where = (ts: number) => {
    const i = points.findIndex((p) => p[0] >= ts);
    const point = (p: Row | undefined) => (p ? { ts: p[0], lat: p[1], lon: p[2] } : undefined);
    return positionAt(point(points[i - 1]), point(points[i]), ts);
  };
  const visits = matchVisits(recorded.visitTaps, plan.stores as never, where as never).flatMap((v) => (v.status === "matched" ? [{ storeId: v.storeId, tapTs: v.tapTs }] : []));
  const events = [
    ...points.map(([ts, lat, lon, accuracy, received]) => ({
      at: received,
      put: () => db.prepare("insert or ignore into points (ts, lat, lon, accuracy, received_at) values (?, ?, ?, ?, ?)").run(ts, lat, lon, accuracy, received),
    })),
    ...(recorded.weather as Record<string, number>[]).map((w) => ({
      at: w.fetched_at!,
      put: () => saveWeather(db, { current: {
        time: w.observed_at! / 1000, temperature_2m: w.temperature_f, apparent_temperature: w.feels_like_f, relative_humidity_2m: w.humidity_pct, precipitation: w.precipitation_in,
        weather_code: w.weather_code, cloud_cover: w.cloud_cover_pct, wind_speed_10m: w.wind_mph, wind_direction_10m: w.wind_from_deg,
        visibility: (w.current as unknown as Record<string, number>).visibility,
      } }, w.fetched_at),
    })),
    ...visits.flatMap(({ storeId, tapTs }, i) => [
      { at: tapTs - 3 * MINUTE, put: () => insertParsed(db, exampleReceipt(`order-${i}`, i, plan.stores.find((s) => s.id === storeId)!, tapTs - 3 * MINUTE), "mcd-example@mctrot.nyc", "", tapTs - 3 * MINUTE) },
      { at: tapTs + 4 * MINUTE, put: () => recordAnswer(db, plan, { orderId: `order-${i}`, eaten: true, ts: tapTs + 4 * MINUTE }) },
    ]),
  ].sort((a, b) => a.at - b.at);
  let done = 0;
  const until = (now: number) => db.transaction(() => {
    while (done < events.length && events[done]!.at <= now) events[done++]!.put();
  })();
  return { db, visits, until, first: visits[0]!.tapTs, last: visits.at(-1)!.tapTs };
}

if (import.meta.main) {
  const [time = "8:30", port = "3000", page = "http://localhost:8010"] = process.argv.slice(2);
  const [h, m] = time.split(":").map(Number);
  const began = Date.parse("2026-11-21T00:00:00-05:00") + (h! * 60 + m!) * MINUTE;
  if (Number.isNaN(began)) throw new Error(`${time} isn't a time like 8:30`);
  const day = novemberDay();
  const map = await loadMap();
  console.log(`Catching up to ${time} on November 21…`);
  for (let now = day.first; now < began; now += 5 * MINUTE) {
    day.until(now);
    while (stepWalk(day.db, plan, map, now));
  }
  const offset = began - Date.now();
  const now = () => Date.now() + offset;
  const tick = () => {
    day.until(now());
    while (stepWalk(day.db, plan, map, now()));
  };
  tick();
  setInterval(tick, 10_000);
  const tmp = mkdtempSync(join(tmpdir(), "rehearsal-"));
  const app = await buildApp({
    db: day.db, plan, version: "rehearsal", startedAt: new Date(), ingestToken: undefined, sessionSecret: undefined,
    origin: `http://localhost:${port}`, rpID: "localhost", postDir: here("../post/"), uploadDir: tmp, mediaUrl: `http://localhost:${port}/media`, mediaDir: tmp,
    guests: { siteOrigin: page, mailer: logMailer(() => {}) }, now, nutrition: loadNutrition(here("../../data/mcd-nutrition.json")),
  });
  await app.listen({ port: Number(port), host: "127.0.0.1" });
  console.log(`It's ${time} on November 21, so the walk shows ${new Date(began - DELAY).toLocaleTimeString("en-US", { timeZone: "America/New_York" })}:\n${page}/?live`);
}
