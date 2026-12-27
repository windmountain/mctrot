// Fetch Manhattan's McDonald's from the McDonald's API. Run by fetch_mcds.sh.
//
// Writes, from two overlapping searches (uptown and downtown), only the stores
// inside the borough's outline (data/borough-boundaries.geojson):
//   - mcdonalds-locations/manhattan/<date>.geojson, a dated snapshot, only if
//     something in it differs from the snapshot before it
//   - data/manhattan-mcdonalds-locations.geojson, a copy of the latest
//     snapshot, which is what everything else reads
// and updates that file's hash and "accessed" date in datapackage.json.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const ROOT = join(import.meta.dirname, "..");
const BOROUGH = "Manhattan";
const SEARCHES = ["fetch_mcds_uptown.sh", "fetch_mcds_downtown.sh"];
const LATEST = "manhattan-mcdonalds-locations"; // its name in datapackage.json
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

// McDonald's own driveThru, indoorPlayGround etc. are "0" for every store:
// the real answers are the tags in filterType.
const TAGS = {
  hasIndoorDining: "INDOORDINING",
  driveThru: "DRIVETHRU",
  indoorPlayGround: "INDOORPLAYGROUND",
  open24Hours: "TWENTYFOURHOURS",
  insideWalmart: "WALMART",
  accessibleKiosks: "KIOSKAUDIOACCESSIBILITY",
  // Nobody here knows what these two mean.
  NED: "NED",
  ROA: "ROA",
};

const IDENTIFIERS = {
  nationalStoreNumber: "NATLSTRNUMBER",
  entityId: "Entity",
  regionId: "Region ID",
  coOp: "Co-Op",
  coOpId: "Co-Op ID",
  CoOpName: "Co-Op Name",
  tvMarketId: "TV-Market ID",
  tvMarketName: "TV-Market Name",
};

const mapValues = (o, f) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, f(v)]));

// What we keep of a store.
export function toFeature({ geometry, properties: p }) {
  if (!Array.isArray(p.filterType)) throw new Error(`${p.shortDescription}: no filterType list`);
  const identifier = (type) => p.identifiers.storeIdentifier.find((i) => i.identifierType === type)?.identifierValue ?? "";
  const ids = mapValues(IDENTIFIERS, identifier);
  if (!ids.nationalStoreNumber) throw new Error(`${p.shortDescription}: no national store number`);
  return {
    type: "Feature",
    geometry: { type: "Point", coordinates: geometry.coordinates },
    properties: {
      ...ids,
      id: p.id,
      shortDescription: p.shortDescription ?? "",
      longDescription: p.longDescription ?? "",
      addressLine1: p.addressLine1 ?? "",
      addressLine2: p.addressLine2 ?? "",
      addressLine3: p.addressLine3 ?? "",
      addressLine4: p.addressLine4 ?? "",
      subDivision: p.subDivision ?? "",
      postcode: p.postcode ?? "",
      customAddress: p.customAddress ?? "",
      telephone: p.telephone ?? "",
      ...Object.fromEntries(DAYS.map((d) => [`restaurantHours${d}`, p.restauranthours?.[`hours${d}`] ?? ""])),
      ...Object.fromEntries(DAYS.map((d) => [`driveThruHours${d}`, p.drivethruhours?.[`driveHours${d}`] ?? ""])),
      openStatus: p.openstatus ?? "",
      ...mapValues(TAGS, (tag) => p.filterType.includes(tag)),
    },
  };
}

const inRing = ([x, y], ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

export const inMultiPolygon = (point, { coordinates }) =>
  coordinates.some(([outer, ...holes]) => inRing(point, outer) && !holes.some((h) => inRing(point, h)));

const metres = ([lon1, lat1], [lon2, lat2]) =>
  Math.hypot((lon2 - lon1) * Math.cos(((lat1 + lat2) / 2) * (Math.PI / 180)), lat2 - lat1) * 111_195;

// A search returns only the nearest 100 stores, nearest first, so it's sure
// of nothing past the farthest one. If part of the borough is past that in
// every search, a store there would look closed when it was only left out.
export function uncovered(replies, outline) {
  const circles = replies.filter((r) => r.features.length).map(({ features }) => {
    const points = features.map((f) => f.geometry.coordinates);
    return { centre: points[0], radius: Math.max(...points.map((p) => metres(points[0], p))) };
  });
  return outline.coordinates.flat(2).filter((p) => !circles.some((c) => metres(c.centre, p) <= c.radius));
}

export function snapshot(replies, outline) {
  const missing = uncovered(replies, outline);
  if (missing.length) throw new Error(`the searches don't reach all of the borough (e.g. ${missing[0]})`);
  const stores = new Map();
  for (const f of replies.flatMap((r) => r.features)) {
    if (!inMultiPolygon(f.geometry.coordinates, outline)) continue;
    const feature = toFeature(f);
    stores.set(feature.properties.nationalStoreNumber, feature);
  }
  if (!stores.size) throw new Error("no stores in the borough");
  return [...stores.values()].sort((a, b) => a.properties.nationalStoreNumber - b.properties.nationalStoreNumber);
}

// One store per line, so git shows which stores changed.
export const serialize = (features) =>
  `{"type":"FeatureCollection","features":[\n${features.map((f) => JSON.stringify(f)).join(",\n")}\n]}\n`;

export function changes(before, after) {
  const byNumber = (list) => new Map(list.map((f) => [f.properties.nationalStoreNumber, f]));
  const old = byNumber(before), now = byNumber(after);
  const name = (f) => `${f.properties.shortDescription} (#${f.properties.nationalStoreNumber})`;
  const lines = [];
  for (const [n, f] of old) if (!now.has(n)) lines.push(`gone: ${name(f)}`);
  for (const [n, f] of now) {
    const was = old.get(n);
    if (!was) {
      lines.push(`new: ${name(f)}`);
      continue;
    }
    const flat = (g) => ({ location: g.geometry.coordinates, ...g.properties });
    const a = flat(was), b = flat(f);
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const [x, y] = [JSON.stringify(a[k]), JSON.stringify(b[k])];
      if (x !== y) lines.push(`${name(f)}: ${k} ${x} -> ${y}`);
    }
  }
  return lines;
}

// The newest snapshot no later than `date`, or undefined.
const latestSnapshot = (folder, date) =>
  readdirSync(folder).filter((f) => f.endsWith(".geojson") && f <= `${date}.geojson`).sort().at(-1);

export function record(root, date, features) {
  const folder = join(root, "mcdonalds-locations", BOROUGH.toLowerCase());
  mkdirSync(folder, { recursive: true });
  const text = serialize(features);
  const messages = [];

  const previous = latestSnapshot(folder, date);
  const before = previous && readFileSync(join(folder, previous), "utf8");
  if (before === text) messages.push(`${features.length} stores, nothing changed since ${previous}: no new snapshot`);
  else {
    if (before) messages.push(`Changed since ${previous}:`, ...changes(JSON.parse(before).features, features).map((l) => `  ${l}`));
    writeFileSync(join(folder, `${date}.geojson`), text);
    messages.push(`Wrote mcdonalds-locations/${BOROUGH.toLowerCase()}/${date}.geojson (${features.length} stores)`);
  }

  const packagePath = join(root, "datapackage.json");
  const dataPackage = JSON.parse(readFileSync(packagePath, "utf8"));
  const resource = dataPackage.resources.find((r) => r.name === LATEST);
  writeFileSync(join(root, resource.path), text);
  resource.hash = `sha256:${createHash("sha256").update(text).digest("hex")}`;
  resource.accessed = date;
  writeFileSync(packagePath, `${JSON.stringify(dataPackage, null, 2)}\n`);
  messages.push(`Wrote ${resource.path}, and its hash and date in datapackage.json`);
  return messages;
}

async function main() {
  const date = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const boundaries = join(ROOT, "data/borough-boundaries.geojson");
  if (!existsSync(boundaries)) throw new Error("data/borough-boundaries.geojson is missing: run `uv run fetch.py`");
  const outline = JSON.parse(readFileSync(boundaries, "utf8")).features.find((f) => f.properties.boroname === BOROUGH).geometry;
  const replies = await Promise.all(SEARCHES.map(async (s) =>
    JSON.parse((await promisify(execFile)("bash", [join(ROOT, "scripts", s)], { maxBuffer: 1 << 26 })).stdout)));
  console.log(record(ROOT, date, snapshot(replies, outline)).join("\n"));
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  main().catch((e) => {
    console.error(`fetch_mcds: ${e.message}`);
    process.exitCode = 1;
  });
