// Dumps an event's database to the recorded.json that export-archive.ts and
// the 3D walk read, so neither needs the database.
//
//   node --experimental-strip-types dump-recorded.ts <database> <out.json> "<attempt's name>" [date dumped]
//
//   e.g. node --experimental-strip-types dump-recorded.ts \
//     ../recorder-redacted-2026-11-21.sqlite zach-rose/2026-11-21/recorded.json "McTrot 5" 2026-11-23
//
// A database with a live 3D walk in it (api/src/walk.ts) also gives walk.json,
// next to that: the walk as it was shown, how wet the pavement was, the wind
// and the visibility, for walk3d/ to play again.
//
// It takes only what's named here: no emails, accounts, battery or speed, and
// only posts and comments that were public. But it takes every GPS point there
// is, so first delete any from outside the walk; it prints when they start and
// end. Node 22 or later; no packages. The database is only read.
import { writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { itemsEaten } from "../api/src/receipts/nutrition.ts";
import { groundBetween, visibilityBetween, windBetween } from "../api/src/pavement.ts";
import { POST_COLUMNS, type Recorded, WEATHER_COLUMNS } from "./db.ts";
import { WEATHER_POINT } from "./weather.ts";

const [database, out, name, dumped = new Date().toLocaleDateString("en-CA")] = process.argv.slice(2);
if (!database || !out || !name) {
  console.error('usage: dump-recorded.ts <database> <out.json> "<attempt\'s name>" [date dumped]');
  process.exit(1);
}
const db = new DatabaseSync(database, { readOnly: true });
const rows = <T>(sql: string) => db.prepare(sql).all() as T[];
type Row = Record<string, string | number | null>;

// What the sky needs of Open-Meteo's reply.
const CURRENT = ["cloud_cover_low", "cloud_cover_mid", "cloud_cover_high", "visibility"];
const source = basename(database);

// Before December 2026 the recorder took check-ins, not orders.
const old = rows("select 1 from sqlite_schema where name = 'visit_taps'").length > 0;

// Each McDonald's once, the first order eaten there: as orders.ts in ../api/src.
function meals(): NonNullable<Recorded["meals"]> {
  const eaten = rows<{ store: string | null; merchant: string | null; ordered: number; ts: number }>(
    `select coalesce(a.store_id, h.store_id) as store, r.merchant_id as merchant, coalesce(r.sent_at, h.ts) as ordered, a.ts
     from answers a left join receipts r on r.id = a.order_id left join hand_orders h on h.id = a.order_id
     where a.eaten = 1 and (r.id is not null or h.id is not null) order by a.ts`,
  );
  const number = (merchant: string | null) => /^MCD-US-0*(\d+)$/.exec(merchant ?? "")?.[1];
  // What was in every receipt, for itemsEaten. Names and quantities only.
  const orders = [
    ...rows<{ id: string; store: string | null; merchant: string | null; eaten: number | null }>(
      "select r.id, a.store_id as store, r.merchant_id as merchant, a.eaten from receipts r left join answers a on a.order_id = r.id order by r.sent_at",
    ).map((r) => ({
      kind: "receipt" as const,
      storeId: r.store ?? number(r.merchant) ?? null,
      eaten: r.eaten === null ? null : r.eaten === 1,
      items: db.prepare("select name, qty from receipt_items where receipt_id = ? order by line").all(r.id) as { name: string; qty: number }[],
    })),
    ...rows<{ store: string; eaten: number | null }>(
      "select coalesce(a.store_id, h.store_id) as store, a.eaten from hand_orders h left join answers a on a.order_id = h.id",
    ).map((h) => ({ kind: "hand" as const, storeId: h.store, eaten: h.eaten === null ? null : h.eaten === 1, items: [] })),
  ];
  const first = new Map<string, NonNullable<Recorded["meals"]>[number]>();
  for (const e of eaten) {
    const storeId = e.store ?? number(e.merchant);
    if (storeId && !first.has(storeId)) first.set(storeId, { storeId, orderedAt: e.ordered, eatenAt: e.ts, items: itemsEaten(orders, storeId) });
  }
  return [...first.values()];
}

const recorded: Recorded & { about: string } = {
  about:
    `What the ${name} recorder recorded, as export-archive.ts reads it: from ${source} (the event database with private details removed), ` +
    `dumped ${dumped} so the database itself isn't needed. ` +
    `points: [ts, lat, lon, accuracy m, when the server received it] (no battery or speed). ${old ? "visitTaps: check-in tap times. " : "meals: each McDonald's eaten at, when it was ordered, when it was eaten, and what its receipts said was in it. "}` +
    "posts: ready, not hidden. " +
    "weather: each reading, with only the cloud and visibility fields of Open-Meteo's reply the sky needs (current). " +
    "guestComments: approved only, with the display name and link each guest chose (no emails or accounts). guestLikes: times only. " +
    "All times are ms since epoch.",
  source,
  points: rows<Row>("select ts, lat, lon, accuracy, received_at from points order by ts").map(
    (p) => [p.ts, p.lat, p.lon, p.accuracy, p.received_at] as Recorded["points"][number],
  ),
  ...(old ? { visitTaps: rows<{ ts: number }>("select ts from visit_taps order by ts").map((t) => t.ts) } : { meals: meals() }),
  posts: rows<Row>(`select ${POST_COLUMNS.join(", ")} from posts where status = 'ready' and hidden = 0 order by ts`),
  weather: rows<Row & { raw: string }>(`select ${WEATHER_COLUMNS.join(", ")}, raw from weather order by fetched_at`).map(({ raw, ...w }) => {
    const { current } = JSON.parse(raw);
    return { ...w, current: Object.fromEntries(CURRENT.filter((c) => c in current).map((c) => [c, current[c]])) };
  }) as Recorded["weather"],
  guestComments: rows(
    `select c.id, c.post_id as postId, a.display_name as name, a.link, c.text, c.created_at as ts
     from guest_comments c join guest_accounts a on a.id = c.account_id
     where c.status = 'approved' order by c.created_at`,
  ),
  guestLikes: rows("select post_id as postId, created_at as ts from guest_likes order by created_at"),
};

writeFileSync(out, `${JSON.stringify(recorded)}\n`);
if (rows("select 1 from sqlite_schema where name = 'walk_line'").length) {
  const line = rows<{ x: number; y: number; ts: number; curb: number }>("select x, y, ts, curb from walk_line order by ts").map((p) => [p.x, p.y, p.ts, p.curb]);
  const stops = rows<{ store_id: string; arrive: number; depart: number | null }>("select store_id, arrive, depart from walk_stops order by arrive").map((s) => ({
    storeId: s.store_id, arrive: s.arrive, depart: s.depart ?? (line.at(-1)![2] as number),
  }));
  if (line.length) {
    const [from, to] = [line[0]![2] as number, line.at(-1)![2] as number];
    const ground = groundBetween(db as never, from, to, WEATHER_POINT);
    const [wind, visibility] = [windBetween(db as never, from, to), visibilityBetween(db as never, from, to)];
    writeFileSync(join(dirname(out), "walk.json"), `${JSON.stringify({ line, stops, ground, wind, visibility })}\n`);
  }
  console.log(line.length ? `walk.json: ${line.length} points, ${stops.length} stops` : "no 3D walk in it");
}
const when = (ts: number) => new Date(ts).toLocaleString("en-US", { timeZone: "America/New_York" });
const { points, visitTaps, meals: eaten, posts, weather, guestComments, guestLikes } = recorded;
console.log(`${out}: ${points.length} GPS points${points.length ? `, ${when(points[0]![0])} to ${when(points.at(-1)![0])}` : ""}`);
console.log(`${visitTaps ? `${visitTaps.length} check-ins` : `${eaten!.length} McDonald's eaten at`}, ${posts.length} posts, ${weather.length} weather readings, ${guestComments.length} comments, ${guestLikes.length} likes`);
