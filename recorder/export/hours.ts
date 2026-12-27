// Each McDonald's weekly opening hours, from the attempt's own copy of the
// store list (mcdonalds-locations.geojson), so a replay keeps the hours of its
// day. The same rules as the site's (scripts/create_mcd_hours.sh,
// scripts/apply_macys_hours.sh and website/data/generate_elm_data.py).

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const DAY = 1440;
const WEEK = 7 * DAY;
const MACYS_STORE = "25055"; // inside Macy's, so only open while Macy's is

export type Window = [from: number, to: number]; // minutes since Monday 00:00
export type Locations = { features: { properties: { nationalStoreNumber: string } & Record<string, unknown> }[] };
export type MacysHours = { weekly: Record<string, { open: string; close: string }> };

// A day's [open, close] in minutes; close runs past 1440 after midnight.
// Missing or malformed hours count as open all day.
function dayRange(hours: unknown): Window {
  const m = typeof hours === "string" ? hours.match(/^(\d\d):(\d\d) - (\d\d):(\d\d)$/) : null;
  if (!m) return [0, DAY];
  const [open, close] = [Number(m[1]) * 60 + Number(m[2]), Number(m[3]) * 60 + Number(m[4])];
  if (close === 0) return [open, DAY];
  return [open, close < open ? close + DAY : close];
}

function weekWindows(days: Window[]): Window[] {
  const spans = days.flatMap(([open, close], i): Window[] => {
    const [from, to] = [i * DAY + open, i * DAY + close];
    if (to > WEEK) return [[from, WEEK], [0, to - WEEK]];
    return to > from ? [[from, to]] : [];
  });
  const merged: Window[] = [];
  for (const [from, to] of spans.sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const last = merged.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

// National store number -> when it's open, in a repeating week.
export function openWindows(locations: Locations, macys?: MacysHours): Map<string, Window[]> {
  return new Map(
    locations.features.map(({ properties: p }) => {
      const days = DAYS.map((d): Window => {
        const [open, close] = dayRange(p[`restaurantHours${d}`]);
        if (p.nationalStoreNumber !== MACYS_STORE || !macys) return [open, close];
        const m = macys.weekly[d]!;
        const [mOpen, mClose] = dayRange(`${m.open} - ${m.close}`);
        return [Math.max(open, mOpen), Math.min(close, mClose)];
      });
      return [p.nationalStoreNumber, weekWindows(days)];
    }),
  );
}
