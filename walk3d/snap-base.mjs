// The city's real shapes under snap.html, for the tiles snap-nov21.mjs drew:
// baked/snap/<tile>.json. Run it after that; only needed once.
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { project } from "./snap.js";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const { west, north } = JSON.parse(readFileSync(here("baked/walkable.json"), "utf8"));
const { tiles, size } = JSON.parse(readFileSync(here("baked/snap/data.json"), "utf8"));
const drawn = new Map(tiles.map((t) => [t, {}]));
const tmp = mkdtempSync(join(tmpdir(), "snap-"));
await Promise.all(["open-space-parks", "roadbed", "sidewalk-polygons", "building-footprints"].map(async (name, layer) => {
  const file = join(tmp, `${name}.geojsonl`);
  await promisify(execFile)("ogr2ogr", ["-f", "GeoJSONSeq", file, here(`../data/${name}.geojson`), "-select", "", "-spat", "-74.022", "40.698", "-73.906", "40.882",
    "-simplify", "0.000002", "-lco", "COORDINATE_PRECISION=6"]);
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line) continue;
    const { geometry: g } = JSON.parse(line.replace(/^\x1e/, ""));
    if (!g) continue;
    for (const polygon of g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : []) {
      const rings = polygon.map((r) => r.map(([lon, lat]) => project(lat, lon)).map(([x, y]) => [+(x - west).toFixed(1), +(north - y).toFixed(1)]));
      const xs = rings[0].map((p) => p[0]);
      const ys = rings[0].map((p) => p[1]);
      const span = (v) => [v.reduce((a, b) => Math.min(a, b)), v.reduce((a, b) => Math.max(a, b))].map((m) => Math.floor(m / size));
      const [[c0, c1], [r0, r1]] = [span(xs), span(ys)];
      const flat = rings.map((r) => r.flat());
      for (let c = c0; c <= c1; c++)
        for (let r = r0; r <= r1; r++) (drawn.get(`${c}_${r}`) ?? {})[layer] === undefined
          ? drawn.has(`${c}_${r}`) && (drawn.get(`${c}_${r}`)[layer] = [flat])
          : drawn.get(`${c}_${r}`)[layer].push(flat);
    }
  }
}));
rmSync(tmp, { recursive: true });
let bytes = 0;
for (const [t, layers] of drawn) {
  const s = JSON.stringify([0, 1, 2, 3].map((i) => layers[i] ?? []));
  bytes += s.length;
  writeFileSync(here(`baked/snap/${t}.json`), s);
}
console.log(`${drawn.size} tiles, ${(bytes / 1e6).toFixed(0)} MB`);
