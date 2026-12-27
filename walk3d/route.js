// A walk made to order: which McDonald's, in what order and when, joined up
// from the legs legs.mjs bakes. No browser or Node parts.
//
//   ?date=2027-01-02&stop=4&stops=4825-285,3364-300,24739-310-330
//
// `stops` is each McDonald's national store number and when the trotter gets
// there, in minutes after midnight in New York as `date` begins (so past 1440
// the next day), then when it leaves, if that isn't `stop` minutes later (it
// waited for the doors to open). The simulator writes this: website/src/Walk.elm.

const AWAY = 60; // m along the walk's first leg, to tell which way it goes
const PACE = 1.5; // m/s, up to the first door
const SPACING = 2; // m between points, so the walk follows the ground
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// As in website/geo/route-legs.json: the lower store number first, which is
// also where the leg starts.
export const legKey = (a, b) => (+a < +b ? `${a}-${b}` : `${b}-${a}`);

const wallClock = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric",
});
// The moment New York's clocks say `minutes` after midnight as `date` (YYYY-MM-DD) begins.
export function newYork(date, minutes = 0) {
  const wall = Date.parse(`${date}T00:00:00Z`) + minutes * 60_000;
  let ms = wall;
  for (let pass = 0; pass < 2; pass++) {
    const p = Object.fromEntries(wallClock.formatToParts(ms).map(({ type, value }) => [type, +value]));
    ms += wall - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  }
  return ms;
}

// The stops in an address, [{ id, arrive, depart }] in ms, or null if it has none.
export function readStops(params) {
  const list = params.get("stops");
  if (!list) return null;
  const date = params.get("date") ?? "";
  const midnight = /^\d{4}-\d\d-\d\d$/.test(date) ? new Date(`${date}T00:00:00Z`) : new Date(NaN);
  const usual = params.get("stop") ?? "";
  const asked = list.split(",").map((s) => /^(\d{1,9})-(\d{1,6})(?:-(\d{1,6}))?$/.exec(s));
  if (isNaN(midnight) || midnight.toISOString().slice(0, 10) !== date || !/^\d{1,5}$/.test(usual) || asked.length < 2 || asked.includes(null))
    throw new Error("This link is incomplete.");
  let last = -Infinity;
  return asked.map(([, id, arrive, depart], i) => {
    if (id === asked[i - 1]?.[1]) throw new Error("This link has the same McDonald's twice in a row.");
    if (+arrive < last || (depart && +depart < +arrive)) throw new Error("This link's times are out of order.");
    last = depart ? +depart : +arrive + +usual;
    return { id, arrive: newYork(date, +arrive), depart: newYork(date, last) };
  });
}

// A leg as baked: { steps, turns }. steps: from point to point in centimetres,
// the first from [0, 0]. turns: the points where it steps onto the sidewalk, or
// off it; it starts on.
export function packLeg(points) {
  let [x, y, on] = [0, 0, 1];
  const [steps, turns] = [[], []];
  points.forEach(([px, py, curb], i) => {
    const [a, b] = [Math.round(px * 100), Math.round(py * 100)];
    steps.push(a - x, b - y);
    [x, y] = [a, b];
    if (curb !== on) turns.push(i), (on = curb);
  });
  return { steps, turns };
}
// Back to [[x, y, on a sidewalk?]], with a point every couple of metres.
export function openLeg({ steps, turns }) {
  const out = [];
  let [x, y, on, t] = [0, 0, 1, 0];
  for (let i = 0; i * 2 < steps.length; i++) {
    const was = [x / 100, y / 100];
    const before = on;
    x += steps[i * 2];
    y += steps[i * 2 + 1];
    if (turns[t] === i) (on = 1 - on), t++;
    const to = [x / 100, y / 100];
    const n = i ? Math.ceil(dist(was, to) / SPACING) : 1;
    for (let k = 1; k < n; k++) out.push([was[0] + ((to[0] - was[0]) * k) / n, was[1] + ((to[1] - was[1]) * k) / n, before]);
    out.push([...to, on]);
  }
  return out;
}

// stops: [{ id, name?, arrive, depart }]. stores: city.json's. legs: legKey =>
// a baked leg. starts: legs.mjs's ways up to each store. Gives { planned, line: [[x, y, ts, on a sidewalk?]], stops:
// [{ store, name?, arrive, depart }] }, for onIsland; store is its place in stores.
export function stitch(stops, stores, legs, starts) {
  // Whole minutes can leave no time at all to get somewhere, or to stop.
  let last = -Infinity;
  const visits = stops.map(({ id, name, arrive, depart }) => {
    const store = stores.findIndex((s) => s.id === id);
    if (store < 0) throw new Error(`There's no McDonald's number ${id} on this map. It may have closed.`);
    const from = Math.max(arrive, last + 1000);
    last = Math.max(depart, from + 1000);
    return { store, ...(name && { name }), arrive: from, depart: last };
  });
  const line = [];
  visits.forEach((v, k) => {
    const door = stores[v.store].door.map((c) => c / 100);
    line.push([...door, v.arrive, 1], [...door, v.depart, 1]);
    const next = visits[k + 1];
    if (!next) return;
    const [a, b] = [stops[k].id, stops[k + 1].id];
    const leg = openLeg(legs(legKey(a, b)));
    if (+a > +b) leg.reverse();
    const far = [0];
    for (let i = 1; i < leg.length; i++) far.push(far[i - 1] + dist(leg[i - 1], leg[i]));
    for (let i = 1; i < leg.length - 1; i++) line.push([leg[i][0], leg[i][1], v.depart + ((next.arrive - v.depart) * far[i]) / far.at(-1), leg[i][2]]);
  });
  // Up to the first door, to see it from outside, from the side the trotter
  // won't leave by.
  let off = 2;
  for (let m = 0; off < line.length - 1 && m < AWAY; off++) m += dist(line[off - 1], line[off]);
  const ways = starts[stops[0].id].map(openLeg);
  const way = ways.sort((a, b) => dist(b.at(-1), line[off]) - dist(a.at(-1), line[off]))[0] ?? [];
  let m = 0;
  const lead = way.slice(1).map((p, i) => [p[0], p[1], visits[0].arrive - ((m += dist(way[i], p)) / PACE) * 1000, p[2]]);
  return { planned: true, line: [...lead.reverse(), ...line], stops: visits };
}
