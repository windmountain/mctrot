// node --experimental-strip-types --test recorder/export/hours.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { openWindows } from "./hours.ts";

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const store = (nationalStoreNumber: string, hours: string | null) => ({
  properties: { nationalStoreNumber, ...Object.fromEntries(DAYS.map((d) => [`restaurantHours${d}`, hours])) },
});
const windows = (n: string, hours: string | null, macys?: Parameters<typeof openWindows>[1]) =>
  openWindows({ features: [store(n, hours)] }, macys).get(n)!;

test("open all day, and hours that aren't given, are one whole week", () => {
  for (const h of ["00:00 - 00:00", "", null]) assert.deepEqual(windows("1", h), [[0, 10080]]);
});

test("days end at midnight, or run past it into the next, Sunday's into Monday", () => {
  assert.deepEqual(windows("1", "06:00 - 00:00").slice(0, 2), [[360, 1440], [1800, 2880]]);
  const late = windows("1", "06:00 - 02:00");
  assert.deepEqual([late[0], late[1], late.at(-1)], [[0, 120], [360, 1560], [9000, 10080]]);
});

test("the McDonald's inside Macy's is open only while Macy's is", () => {
  const macys = { weekly: Object.fromEntries(DAYS.map((d) => [d, { open: "10:00", close: "20:00" }])) };
  assert.deepEqual(windows("25055", "08:00 - 21:00", macys)[0], [600, 1200]);
  assert.deepEqual(windows("25055", "08:00 - 21:00")[0], [480, 1260]);
  assert.deepEqual(windows("1", "08:00 - 21:00", macys)[0], [480, 1260]);
});
