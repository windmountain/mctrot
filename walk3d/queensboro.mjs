// The outlines of the Queensboro Bridge's roadways: baked/queensboro.json.
//
//   node queensboro.mjs         needs data/ and ogr2ogr
//
// { decks: { upper, lower, outer: [polygon: [ring: [[x, y]]]] } }, in metres.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { project } from "./snap.js";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const load = (name) =>
  execFileSync("ogr2ogr", ["-f", "GeoJSONSeq", "/vsistdout/", here(`../data/${name}.geojson`), "-spat", "-73.970", "40.750", "-73.935", "40.767"],
    { maxBuffer: 1e9, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
    .split("\n").filter(Boolean).map((l) => JSON.parse(l.replace(/^\x1e/, "")));

const [WEST, EAST] = [1700, 3500]; // Second Avenue's side, to well into Queens
// Past the sides are ramps to the streets, which aren't the bridge.
const SLANT = 0.0145; // how far it drifts from square to the streets
const EDGES = [(p) => p[0] - WEST, (p) => EAST - p[0], (p) => p[1] + 2810 + (p[0] - 1750) * SLANT, (p) => -2750 - p[1]];
const cut = (ring, side) => // keep what's on the right side of a line across the bridge
  ring.flatMap((a, i) => {
    const b = ring[(i + 1) % ring.length];
    const [da, db] = [side(a), side(b)];
    const t = da / (da - db);
    return [...(da >= 0 ? [a] : []), ...(da >= 0 !== db >= 0 ? [[a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]] : [])];
  });
const DECKS = {
  upper: ["10350004193.0", "10350004878.0"],
  lower: ["10350004346.0", "10350004347.0"],
  outer: ["10350004518.0", "10380000921.0"], // the south roadway, and the path on the north
};
const shapes = [...load("roadbed"), ...load("sidewalk-polygons")];
const decks = Object.fromEntries(Object.entries(DECKS).map(([name, ids]) => [name,
  shapes.filter((f) => ids.includes(f.properties.source_id)).flatMap((f) => f.geometry.coordinates.map((polygon) =>
    polygon.map((r) => EDGES.reduce(cut, r.slice(0, -1).map(([lon, lat]) => project(lat, lon))).map((p) => p.map((v) => +v.toFixed(2)))).filter((r) => r.length > 2)))
    .filter((p) => p.length)]));
for (const [name, list] of Object.entries(decks)) if (!list.length) throw new Error(`No ${name} deck in data/`);

const json = JSON.stringify({ decks });
writeFileSync(here("baked/queensboro.json"), json);
console.log(`Decks of ${Object.values(decks).map((d) => d.length).join(", ")} pieces; ${(json.length / 1e3).toFixed(0)} KB`);
