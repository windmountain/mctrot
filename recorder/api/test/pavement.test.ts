import assert from "node:assert/strict";
import { test } from "node:test";
import { drying, pavementOver, type Reading, sunshine } from "../src/pavement.ts";

const QUARTER = 15 * 60_000;
const [LAT, LON] = [40.7831, -73.9712];
// Hours of the same weather, one after another, from a time on January 2.
type Spell = { hours: number } & Partial<Omit<Reading, "mm" | "ts" | "over">> & { mmPerHour?: number };
function after(from: string, ...spells: Spell[]) {
  let ts = Date.parse(`2027-01-02T${from}:00-05:00`);
  const readings: Reading[] = [];
  const ends: number[] = [];
  for (const { hours, mmPerHour = 0, ...rest } of spells) {
    for (let i = 0; i < hours * 4; i++) readings.push({ ts: (ts += QUARTER), over: QUARTER, tempC: 5, humidityPct: 60, windMs: 4, cloudPct: 20, code: 0, ...rest, mm: mmPerHour / 4 });
    ends.push(readings.length - 1);
  }
  const all = pavementOver(readings, LAT, LON);
  return { all, at: ends.map((i) => all[i]!) };
}
const RAIN = { code: 61, mmPerHour: 2, humidityPct: 92, cloudPct: 100 };
const SNOW = { code: 73, mmPerHour: 1, humidityPct: 90, cloudPct: 100 };

test("dry weather keeps it dry", () => {
  const { all } = after("00:00", { hours: 24 });
  assert.ok(all.every(({ road, walk }) => road.water + road.snow + walk.water + walk.snow === 0));
});

test("rain wets it in minutes, and fills the pits but no more", () => {
  const { all } = after("05:00", { hours: 6, ...RAIN });
  assert.ok(all[0]!.road.water > 0.4 && all[0]!.road.water < 0.55, `${all[0]!.road.water}`);
  const { road, walk } = all.at(-1)!;
  assert.ok(road.water > 1 && road.water < 1.4 && walk.water > 1 && walk.water < 1.4, `${road.water} ${walk.water}`);
  const { road: poured } = after("05:00", { hours: 6, ...RAIN, mmPerHour: 20 }).at[0]!;
  assert.ok(poured.water > road.water && poured.water < 4, `${poured.water}`);
});

test("it dries in hours by day, slower by night, and concrete stays damp longer", () => {
  const dry = (from: string, spell = {}) => {
    const { all } = after(from, { hours: 1, ...RAIN }, { hours: 60, ...spell });
    return (["road", "walk"] as const).map((k) => all.slice(4).findIndex((p) => p[k].water < 0.05) / 4);
  };
  const [day, still] = [dry("08:00", { tempC: 15, windMs: 6, humidityPct: 45 }), dry("17:00", { tempC: 2, windMs: 1, humidityPct: 85 })];
  console.log(`  hours to dry: a mild day ${day}, a still winter night ${still}`);
  assert.ok(day[0]! > 1 && day[0]! < 8 && day[1]! >= day[0]!, `${day}`);
  assert.ok(still[0]! > 12, `${still}`);
});

test("evaporation is about what's measured", () => {
  const noon = drying(28, 45, 3, sunshine(70, 10), 10);
  const night = drying(0, 80, 1, 0, 50);
  assert.ok(noon > 0.5 && noon < 1.1, `${noon} mm/h`); // open water at noon in July
  assert.ok(night > 0 && night < 0.05, `${night} mm/h`);
  assert.equal(drying(5, 100, 5, 0, 100), 0);
  assert.equal(sunshine(-5, 0), 0);
});

test("snow lies when it's cold, and no one clears it; at 5° it's only wet", () => {
  const [cold] = after("03:00", { hours: 3, ...SNOW, tempC: -4 }).at;
  assert.ok(cold!.walk.snow > 2.9 && cold!.road.snow > 2.9, JSON.stringify(cold));
  const [, later] = after("03:00", { hours: 3, ...SNOW, tempC: -8 }, { hours: 4, tempC: -8, cloudPct: 100 }).at;
  assert.ok(later!.road.snow > 2.9 && later!.walk.snow > 2.9, JSON.stringify(later));
  const [near] = after("03:00", { hours: 3, ...SNOW, tempC: -0.5 }).at; // sidewalks go white first
  assert.ok(near!.walk.snow > 1.3 * near!.road.snow, JSON.stringify(near));
  const [mild] = after("03:00", { hours: 3, ...SNOW, tempC: 5 }).at;
  assert.ok(mild!.walk.snow < 0.01 && mild!.walk.water > 0.7, JSON.stringify(mild));
});

test("snow early, then a thaw: white at dawn, wet by the afternoon", () => {
  const { at } = after("03:00", { hours: 3, ...SNOW, tempC: -2 }, { hours: 3, tempC: 1, cloudPct: 80 }, { hours: 6, tempC: 5 });
  const [dawn, morning, afternoon] = at;
  assert.ok(dawn!.walk.snow > 1 && morning!.walk.snow < dawn!.walk.snow && morning!.road.snow < morning!.walk.snow);
  assert.ok(morning!.road.water > 0.1);
  assert.ok(afternoon!.walk.snow < 0.05, JSON.stringify(afternoon));
});

test("no water comes from nowhere, whatever's missing from the readings", () => {
  const none = { tempC: null, humidityPct: null, windMs: null, cloudPct: null, code: null };
  const { all } = after("00:00", { hours: 3, ...none }, { hours: 3, ...SNOW, ...none, code: 73, tempC: -3 }, { hours: 24, ...none });
  let fallen = 0;
  all.forEach((p, i) => {
    if (i >= 12 && i < 24) fallen += 0.25;
    for (const { water, snow } of [p.road, p.walk]) assert.ok(water >= 0 && snow >= 0 && water + snow <= fallen + 1e-9);
  });
  assert.deepEqual(pavementOver([], LAT, LON), []);
});
