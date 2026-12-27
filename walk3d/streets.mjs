// A picture of all Manhattan's streets, for the minimap when it's zoomed far
// out: baked/streets.png, and where it goes, baked/streets.json. And the
// water, for the ground: baked/water.png and baked/shore.json.
//
//   node streets.mjs            after walkable.mjs; needs data/
import { readFileSync, writeFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";
import { MAP } from "./minimap.js";
import { KIND, project } from "./snap.js";

const CELL = 4; // m to a pixel
const here = (p) => new URL(p, import.meta.url);
const { west, north, cols, rows } = JSON.parse(readFileSync(here("baked/walkable.json"), "utf8"));
const kind = readFileSync(here("baked/walkable.bin"));
const boroughs = JSON.parse(readFileSync(here("../data/borough-boundaries.geojson"), "utf8")).features
  .map((f) => ({ name: f.properties.boroname, rings: f.geometry.coordinates.flat().map((r) => r.map(([lon, lat]) => project(lat, lon))) }));

// Calls each(c, r) for every pixel, `cell` metres across, inside the rings.
function fill(rings, cell, wide, high, each) {
  for (let r = 0; r < high; r++) {
    const y = north - (r + 0.5) * cell;
    const xs = [];
    for (const ring of rings)
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [a, b] = [ring[j], ring[i]];
        if (a[1] > y !== b[1] > y) xs.push(a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
      }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2)
      for (let c = Math.max(0, Math.ceil((xs[k] - west) / cell - 0.5)); c < Math.min(wide, (xs[k + 1] - west) / cell - 0.5); c++) each(c, r);
  }
}

// Each pixel: 0 off the island, or 1 to 15 for how much of it is street.
const [wide, high] = [Math.floor(cols / CELL), Math.floor(rows / CELL)];
const pixels = new Uint8Array(wide * high);
fill(boroughs.find((b) => b.name === "Manhattan").rings, CELL, wide, high, (c, r) => {
  let street = 0;
  for (let i = 0; i < CELL; i++)
    for (let j = 0; j < CELL; j++) {
      const v = kind[(r * CELL + j) * cols + c * CELL + i];
      if (v === KIND.road || v === KIND.crossing) street++;
    }
  pixels[r * wide + c] = 1 + Math.round((14 * street) / CELL ** 2);
});

// As a PNG: 16 colours, two pixels to a byte.
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const [block, street] = [rgb(MAP.block), rgb(MAP.street)];
const palette = [rgb(MAP.water), ...Array.from({ length: 15 }, (_, i) => block.map((v, k) => Math.round(v + ((street[k] - v) * i) / 14)))];
// Without a palette, a gray of 256.
function png(pixels, wide, high, palette) {
  const line = (palette ? Math.ceil(wide / 2) : wide) + 1;
  const raw = Buffer.alloc(line * high);
  pixels.forEach((v, i) => {
    const c = i % wide;
    const row = Math.floor(i / wide) * line + 1;
    if (palette) raw[row + (c >> 1)] |= c % 2 ? v : v << 4;
    else raw[row + c] = v;
  });
  const chunk = (type, body) => {
    const b = Buffer.concat([Buffer.alloc(4), Buffer.from(type), body, Buffer.alloc(4)]);
    b.writeUInt32BE(body.length, 0);
    b.writeUInt32BE(crc32(b.subarray(4, -4)), b.length - 4);
    return b;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(wide, 0);
  head.writeUInt32BE(high, 4);
  head.set(palette ? [4, 3, 0, 0, 0] : [8, 0, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", head), ...(palette ? [chunk("PLTE", Buffer.from(palette.flat()))] : []), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

// How far each spot is from the water: 128 on the shore, more on land, less
// in the water, 3 to a metre. Between pixels that still gives a smooth line.
const GROUND = 5; // m to a pixel
const FAR = 42; // m
const [gw, gh] = [cols, rows].map((v) => Math.floor(v / GROUND));
const away = new Float32Array(gw * gh).fill(FAR);
const lines = []; // the shores about, as lines of points
for (const { rings } of boroughs)
  for (const ring of rings) {
    let run = null;
    for (let i = 0; i + 1 < ring.length; i++) {
      const [a, b] = [ring[i], ring[i + 1]];
      const [x0, x1, y0, y1] = [Math.min(a[0], b[0]), Math.max(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[1], b[1])];
      if (x1 < west || x0 > west + cols || y1 < north - rows || y0 > north) {
        run = null;
        continue;
      }
      if (!run) lines.push((run = [a]));
      run.push(b);
      const long = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 || 1;
      for (let r = Math.max(0, Math.floor((north - y1 - FAR) / GROUND)); r <= Math.min(gh - 1, (north - y0 + FAR) / GROUND); r++)
        for (let c = Math.max(0, Math.floor((x0 - FAR - west) / GROUND)); c <= Math.min(gw - 1, (x1 + FAR - west) / GROUND); c++) {
          const [x, y] = [west + (c + 0.5) * GROUND, north - (r + 0.5) * GROUND];
          const u = Math.max(0, Math.min(1, ((x - a[0]) * (b[0] - a[0]) + (y - a[1]) * (b[1] - a[1])) / long));
          const d = Math.hypot(x - a[0] - u * (b[0] - a[0]), y - a[1] - u * (b[1] - a[1]));
          if (d < away[r * gw + c]) away[r * gw + c] = d;
        }
    }
  }
const land = Uint8Array.from(away, (d) => 127 - Math.round(d * 3));
for (const { rings } of boroughs) fill(rings, GROUND, gw, gh, (c, r) => (land[r * gw + c] = 128 + Math.round(away[r * gw + c] * 3)));
const files = {
  "streets.png": png(pixels, wide, high, palette),
  "water.png": png(land, gw, gh),
  "shore.json": JSON.stringify(lines.map((l) => l.map((p) => p.map((v) => +v.toFixed(1))))),
  "streets.json": JSON.stringify({ west, north, cell: CELL, water: [gw * GROUND, gh * GROUND] }),
};
for (const [name, what] of Object.entries(files)) {
  writeFileSync(here(`baked/${name}`), what);
  console.log(`${name} ${(what.length / 1e3).toFixed(0)} KB`);
}
