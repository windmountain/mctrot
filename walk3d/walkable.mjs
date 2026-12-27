// Where a trotter can walk, all over Manhattan: baked/walkable.bin, one byte
// per square metre in rows and columns turned to the street grid, for snapping GPS tracks to (snap.js).
//
//   node walkable.mjs
//
// Needs data/ (fetch.py), ogr2ogr and gdal_rasterize.
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { KIND, PIPELINE, project } from "./snap.js";

const run = promisify(execFile);
const data = fileURLToPath(new URL("../data/", import.meta.url));
const out = fileURLToPath(new URL("./baked/", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "walkable-"));

const [WEST, SOUTH, EAST, NORTH] = [-74.022, 40.698, -73.906, 40.882];
// The grid holds the borough, turned to its streets, and 50 m around it.
const shore = JSON.parse(readFileSync(join(data, "borough-boundaries.geojson"), "utf8"))
  .features.find((f) => Object.values(f.properties).includes("Manhattan"))
  .geometry.coordinates.flat(2).map(([lon, lat]) => project(lat, lon));
const reach = (i, pick) => shore.reduce((a, p) => pick(a, p[i]), shore[0][i]);
const [w, s] = [0, 1].map((i) => Math.floor(reach(i, Math.min)) - 50);
const [e, n] = [0, 1].map((i) => Math.ceil(reach(i, Math.max)) + 50);
const [cols, rows] = [e - w, n - s];

const local = (name, extra = []) => {
  const file = join(tmp, `${name}.gpkg`);
  return run("ogr2ogr", ["-f", "GPKG", file, join(data, `${name}.geojson`), "-nln", "shapes", "-select", "",
    "-spat", ...[WEST, SOUTH, EAST, NORTH].map(String), "-ct", PIPELINE, "-s_srs", "OGC:CRS84", "-t_srs", "EPSG:32618", ...extra]).then(() => file);
};
async function layer(name) {
  const raw = join(tmp, `${name}.bin`);
  await run("gdal_rasterize", ["-q", "-of", "ENVI", "-ot", "Byte", "-burn", "1", "-te", ...[w, s, e, n].map(String),
    "-tr", "1", "1", "-l", "shapes", await local(name), raw]);
  return readFileSync(raw);
}
// Corners: where three or more ends of streets meet.
async function corners() {
  const file = join(tmp, "streets.geojson");
  await run("ogr2ogr", ["-f", "GeoJSON", file, join(data, "street-centerline.geojson"), "-select", "",
    "-spat", ...[WEST, SOUTH, EAST, NORTH].map(String)]);
  const ends = new Map();
  for (const { geometry: g } of JSON.parse(readFileSync(file, "utf8")).features)
    for (const line of g.type === "LineString" ? [g.coordinates] : g.coordinates)
      for (const [lon, lat] of [line[0], line.at(-1)]) {
        const p = project(lat, lon);
        const k = p.map((v) => Math.round(v)).join();
        ends.set(k, { p, count: (ends.get(k)?.count ?? 0) + 1 });
      }
  return [...ends.values()].filter((c) => c.count >= 3).map((c) => c.p);
}

const [parks, roads, sidewalks, buildings, crossings] = await Promise.all([
  layer("open-space-parks"), layer("roadbed"), layer("sidewalk-polygons"), layer("building-footprints"), corners(),
]);
rmSync(tmp, { recursive: true });

// Rows run north to south, as GDAL writes them.
const kind = new Uint8Array(cols * rows); // KIND.other
for (const [from, k] of [[parks, KIND.park], [roads, KIND.road]])
  for (let i = 0; i < kind.length; i++) if (from[i]) kind[i] = k;
// Around a corner the road is a crossing.
const REACH = 16; // m
for (const [x, y] of crossings)
  for (let i = -REACH; i <= REACH; i++)
    for (let j = -REACH; j <= REACH; j++) {
      const c = Math.floor(x + i - w);
      const r = Math.floor(n - (y + j));
      if (c < 0 || r < 0 || c >= cols || r >= rows || Math.hypot(i, j) > REACH) continue;
      if (kind[r * cols + c] === KIND.road) kind[r * cols + c] = KIND.crossing;
    }
for (const [from, k] of [[sidewalks, KIND.sidewalk], [buildings, KIND.building]])
  for (let i = 0; i < kind.length; i++) if (from[i]) kind[i] = k;

mkdirSync(out, { recursive: true });
writeFileSync(join(out, "walkable.bin"), kind);
writeFileSync(join(out, "walkable.json"), JSON.stringify({ west: w, north: n, cols, rows }));
const share = Object.entries(KIND).map(([name, k]) => {
  let c = 0;
  for (const v of kind) if (v === k) c++;
  return `${name} ${(c / 1e6).toFixed(1)}`;
});
console.log(`${cols} × ${rows} m, ${crossings.length} corners; km²: ${share.join(", ")}`);
