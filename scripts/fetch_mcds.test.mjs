import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { changes, inMultiPolygon, record, serialize, snapshot } from "./fetch_mcds.mjs";

const square = (a, b) => [[a, a], [b, a], [b, b], [a, b], [a, a]];
const outline = { type: "MultiPolygon", coordinates: [[square(0, 1), square(0.4, 0.6)]] };

const store = (number, coordinates, { tags = [], ...more } = {}) => ({
  geometry: { coordinates },
  properties: {
    id: `${number}:en-US`, shortDescription: `S${number}`, filterType: tags, driveThru: "0",
    restauranthours: { hoursFriday: "06:00 - 00:00" }, todayHours: "whatever",
    identifiers: { storeIdentifier: [{ identifierType: "NATLSTRNUMBER", identifierValue: String(number) }] },
    ...more,
  },
});
// Its first store is the centre, its last far enough out to cover the square.
const reply = (...stores) => ({ features: [store(10, [0.2, 0.2]), ...stores, store(99, [3, 3])] });

test("keeps only stores inside the outline, in store number order", () => {
  const kept = snapshot([reply(store(9, [0.8, 0.8]), store(5, [0.5, 0.5]))], outline);
  assert.deepEqual(kept.map((f) => f.properties.nationalStoreNumber), ["9", "10"]);
  assert.equal(inMultiPolygon([0.5, 0.5], outline), false, "holes are outside");
});

test("drive-thrus come from the tags, not the field that is always \"0\"", () => {
  const [a, b] = snapshot([reply(store(11, [0.8, 0.8], { tags: ["DRIVETHRU"] }))], outline);
  assert.equal(a.properties.driveThru, false);
  assert.equal(b.properties.driveThru, true);
});

test("today's hours and the order of the reply don't count as changes; weekly hours do", () => {
  const s = (o) => store(11, [0.8, 0.8], o);
  const other = store(12, [0.7, 0.7]);
  const before = snapshot([reply(s(), other)], outline);
  const same = snapshot([reply(other, s({ todayHours: "closed" }))], outline);
  assert.equal(serialize(same), serialize(before));
  assert.deepEqual(changes(before, same), []);
  const holiday = snapshot([reply(s({ restauranthours: { hoursFriday: "" } }), other)], outline);
  assert.deepEqual(changes(before, holiday), ['S11 (#11): restaurantHoursFriday "06:00 - 00:00" -> ""']);
});

test("reports stores that open and close", () => {
  const before = snapshot([reply(store(11, [0.8, 0.8]))], outline);
  const after = snapshot([reply(store(12, [0.8, 0.8]))], outline);
  assert.deepEqual(changes(before, after), ["gone: S11 (#11)", "new: S12 (#12)"]);
});

test("refuses a search that doesn't reach the whole borough", () => {
  assert.throws(() => snapshot([{ features: [store(10, [0.2, 0.2]), store(11, [0.3, 0.3])] }], outline), /don't reach/);
  assert.throws(() => snapshot([{ features: [] }], outline), /don't reach/);
});

test("a new snapshot only when something changed; data/ always gets the latest", (t) => {
  const root = mkdtempSync(join(tmpdir(), "mcds-"));
  t.after(() => rmSync(root, { recursive: true }));
  mkdirSync(join(root, "data"));
  const path = "data/manhattan-mcdonalds-locations.geojson";
  writeFileSync(join(root, "datapackage.json"), JSON.stringify({ resources: [{ name: "manhattan-mcdonalds-locations", path }] }));
  const at = (o) => snapshot([reply(store(11, [0.8, 0.8], o))], outline);
  const snapshots = () => readdirSync(join(root, "mcdonalds-locations/manhattan"));
  const resource = () => JSON.parse(readFileSync(join(root, "datapackage.json"), "utf8")).resources[0];

  record(root, "2026-12-11", at({}));
  const { hash } = resource();
  record(root, "2026-12-12", at({}));
  assert.deepEqual(snapshots(), ["2026-12-11.geojson"]);
  assert.deepEqual([resource().hash, resource().accessed], [hash, "2026-12-12"]);

  record(root, "2026-12-13", at({ openstatus: "CLOSED" }));
  assert.deepEqual(snapshots(), ["2026-12-11.geojson", "2026-12-13.geojson"]);
  assert.equal(readFileSync(join(root, path), "utf8"), readFileSync(join(root, "mcdonalds-locations/manhattan/2026-12-13.geojson"), "utf8"));
  assert.notEqual(resource().hash, hash);
});
