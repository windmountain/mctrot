// The planned walk for the 3D view, from the simulator's GPX:
// baked/walks/<its day>.json, like walk-track.mjs's for a real one.
//
//   node planned-walk.mjs [route.gpx]      default ../recorder/route-plan.gpx
//
// Needs baked/legs/ (legs.mjs) and baked/island/ (island.mjs). route.js says
// what's in the file: its points are metres on the turned grid.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { stitch } from "./route.js";

const here = (p) => new URL(p, import.meta.url);
const read = (p) => JSON.parse(readFileSync(here(p), "utf8"));
const gpx = readFileSync(process.argv[2] ?? here("../recorder/route-plan.gpx"), "utf8");
const text = (s, tag) => s.match(new RegExp(`<${tag}>([^<]*)</${tag}>`))?.[1]
  .replace(/&(apos|quot|lt|gt|amp);/g, (_, e) => ({ apos: "'", quot: '"', lt: "<", gt: ">", amp: "&" })[e]);
const stops = [...gpx.matchAll(/<wpt [\s\S]*?<\/wpt>/g)].map(([w]) => ({
  id: text(w, "mctrot:mcdId"), name: text(w, "name"), arrive: Date.parse(text(w, "mctrot:arrive")), depart: Date.parse(text(w, "mctrot:depart")),
}));
const walk = stitch(stops, read("baked/island/city.json").stores, (key) => read(`baked/legs/${key}.json`), read("baked/legs/starts.json"));
walk.line = walk.line.map(([x, y, ts, on]) => [+x.toFixed(2), +y.toFixed(2), Math.round(ts), on]);

const day = new Date(stops[0].arrive).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
mkdirSync(here("baked/walks/"), { recursive: true });
const json = JSON.stringify(walk);
writeFileSync(here(`baked/walks/${day}.json`), json);
const m = walk.line.reduce((s, p, i, l) => (i ? s + Math.hypot(p[0] - l[i - 1][0], p[1] - l[i - 1][1]) : 0), 0);
console.log(`${day}: ${stops.length} stops, ${(m / 1000).toFixed(1)} km, ${walk.line.length} points, ${(json.length / 1e3).toFixed(0)} KB`);
