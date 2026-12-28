// Where I was at a moment, from the GPS track. Worked out every time it's
// asked for, never stored: the points around it may arrive minutes later
// from Overland's queue.
import type { Db } from "./db.ts";

export const MAX_GAP_MS = 10 * 60_000; // interpolate across GPS gaps up to this
export const NEAR_MS = 2 * 60_000; // or use one fix this close to the moment

export type LatLon = { lat: number; lon: number };
type Fix = LatLon & { ts: number };

export type Where = { kind: "at"; at: LatLon } | { kind: "pending" } | { kind: "none" };

// Where I was at time `ts`, from the fixes just before and after it.
export function positionAt(before: Fix | undefined, after: Fix | undefined, ts: number): Where {
  if (before && after && after.ts - before.ts <= MAX_GAP_MS) {
    const f = after.ts === before.ts ? 0 : (ts - before.ts) / (after.ts - before.ts);
    return {
      kind: "at",
      at: { lat: before.lat + f * (after.lat - before.lat), lon: before.lon + f * (after.lon - before.lon) },
    };
  }
  if (before && ts - before.ts <= NEAR_MS) return { kind: "at", at: before };
  if (after && after.ts - ts <= NEAR_MS) return { kind: "at", at: after };
  // Nothing recorded after it yet: Overland may still be catching up.
  if (!after) return { kind: "pending" };
  return { kind: "none" };
}

export function positionFromDb(db: Db, ts: number): Where {
  const before = db
    .prepare("select ts, lat, lon from points where ts <= ? order by ts desc limit 1")
    .get(ts) as Fix | undefined;
  const after = db
    .prepare("select ts, lat, lon from points where ts >= ? order by ts limit 1")
    .get(ts) as Fix | undefined;
  return positionAt(before, after, ts);
}

export function metres(a: LatLon, b: LatLon): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}
