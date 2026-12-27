// Dumps an event's database to the recorded.json that export-archive.ts and
// the 3D walk read, so neither needs the database.
//
//   node --experimental-strip-types dump-recorded.ts <database> <out.json> "<attempt's name>" [date dumped]
//
//   e.g. node --experimental-strip-types dump-recorded.ts \
//     ../recorder-redacted-2026-11-21.sqlite zach-rose/2026-11-21/recorded.json "McTrot 5" 2026-11-23
//
// It takes only what's named here: no emails, accounts, battery or speed, and
// only posts and comments that were public. But it takes every GPS point there
// is, so first delete any from outside the walk; it prints when they start and
// end. Node 22 or later; no packages. The database is only read.
import { writeFileSync } from "node:fs";
import { basename } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { POST_COLUMNS, type Recorded, WEATHER_COLUMNS } from "./db.ts";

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

const recorded: Recorded & { about: string } = {
  about:
    `What the ${name} recorder recorded, as export-archive.ts reads it: from ${source} (the event database with private details removed), ` +
    `dumped ${dumped} so the database itself isn't needed. ` +
    "points: [ts, lat, lon, accuracy m, when the server received it] (no battery or speed). visitTaps: check-in tap times. posts: ready, not hidden. " +
    "weather: each reading, with only the cloud and visibility fields of Open-Meteo's reply the sky needs (current). " +
    "guestComments: approved only, with the display name and link each guest chose (no emails or accounts). guestLikes: times only. " +
    "All times are ms since epoch.",
  source,
  points: rows<Row>("select ts, lat, lon, accuracy, received_at from points order by ts").map(
    (p) => [p.ts, p.lat, p.lon, p.accuracy, p.received_at] as Recorded["points"][number],
  ),
  visitTaps: rows<{ ts: number }>("select ts from visit_taps order by ts").map((t) => t.ts),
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
const when = (ts: number) => new Date(ts).toLocaleString("en-US", { timeZone: "America/New_York" });
const { points, visitTaps, posts, weather, guestComments, guestLikes } = recorded;
console.log(`${out}: ${points.length} GPS points${points.length ? `, ${when(points[0]![0])} to ${when(points.at(-1)![0])}` : ""}`);
console.log(`${visitTaps.length} check-ins, ${posts.length} posts, ${weather.length} weather readings, ${guestComments.length} comments, ${guestLikes.length} likes`);
