// When the trotter really went into each McDonald's and came out, from GPS
// alone. No browser or Node parts.
//
// GPS is at its worst indoors, but good on the way there and the way off. So
// this times the walk through a ring round the door: in at one moment, out at
// another. At a walker's pace that much of the way takes so long; what's left
// over was spent inside, starting when they'd have reached the door. Walking
// straight past leaves nothing over. Neither does picking up an order in 20
// seconds, so an order from there is what tells those two apart.
export const STOP = {
  ring: 40, // m from the door
  gone: 60, // m: this far off again and they've left; until then, it's GPS wandering
  accuracy: 30, // m: only fixes at least this good say when they came and went
  pace: 1.3, // m/s, if the fixes don't say
  least: 40_000, // ms left over that means they went in, with no order to say so
  quick: 20_000, // ms: the shortest visit there is, in and out again
  ordered: 30 * 60_000, // ms: how long before getting there an order may be made
  after: 2 * 60_000, // ms: and how long after leaving, as clocks and doors go
};

const dist = (a, b) => Math.hypot(a.x - b[0], a.y - b[1]);

// fixes: [{ ts, x, y, accuracy }] in time order. doors: [[x, y]], by store.
// orders: [{ store, ts }], if known: from its receipt, so they were there.
// Gives [{ store, arrive, depart, ordered }] in time order; depart is null if they
// hadn't come out by the last fix.
export function findStops(fixes, doors, orders = [], options = {}) {
  const o = { ...STOP, ...options };
  const good = fixes.filter((f) => (f.accuracy ?? 0) <= o.accuracy);
  const found = doors.flatMap((door, store) => through(good, door, o).map((v) => ({ ...v, store })));
  const now = fixes.at(-1)?.ts ?? 0; // however bad: indoors there may be no good ones
  const inside = (v) => (v.depart ?? now) - v.arrive;
  // Each order goes with one visit: the one under way, or else the longest
  // near it, but one still to come before one that's over.
  for (const { store, ts } of orders) {
    const could = found.filter((v) => v.store === store && ts > v.arrive - o.ordered && ts < (v.depart ?? Infinity) + o.after);
    const during = (v) => (ts >= v.arrive - o.quick && ts <= (v.depart ?? Infinity) + o.quick ? 1 : 0);
    const ahead = (v) => ((v.depart ?? Infinity) > ts ? 1 : 0);
    const best = could.sort((a, b) => during(b) - during(a) || ahead(b) - ahead(a) || inside(b) - inside(a))[0];
    if (best) best.order = true;
  }
  const stops = found.filter((v) => v.order || inside(v) >= o.least);
  for (const v of stops) {
    if (v.depart === null || inside(v) >= o.quick) continue;
    const middle = (v.arrive + v.depart) / 2;
    [v.arrive, v.depart] = [middle - o.quick / 2, middle + o.quick / 2];
  }
  // Two McDonald's near each other can both look visited: the ordered one was,
  // or else the one nearer to most of the fixes from then, good or bad.
  const nearer = (a, b) => {
    const [from, to] = [Math.min(a.arrive, b.arrive), Math.max(a.depart ?? now, b.depart ?? now)];
    const then = fixes.filter((f) => f.ts >= from && f.ts <= to);
    return then.filter((f) => dist(f, doors[a.store]) < dist(f, doors[b.store])).length > then.length / 2;
  };
  const better = (a, b) => (Boolean(a.order) !== Boolean(b.order) ? a.order : nearer(a, b));
  const clash = (a, b) => a.arrive < (b.depart ?? Infinity) && b.arrive < (a.depart ?? Infinity);
  return stops
    .filter((a) => !stops.some((b) => b !== a && b.store !== a.store && clash(a, b) && better(b, a)))
    .sort((a, b) => a.arrive - b.arrive)
    .map(({ store, arrive, depart, order }) => ({ store, arrive: Math.round(arrive), depart: depart === null ? null : Math.round(depart), ordered: Boolean(order) }));
}

// Each time through the ring round one door.
function through(fixes, door, o) {
  const out = [];
  const far = fixes.map((f) => dist(f, door));
  // The moment between two fixes when they crossed the ring.
  const crossed = (i, j) => fixes[i].ts + ((fixes[j].ts - fixes[i].ts) * (far[i] - o.ring)) / (far[i] - far[j] || 1);
  for (let i = 0; i < fixes.length; i++) {
    if (far[i] > o.ring) continue;
    const first = i;
    let last = i;
    while (i + 1 < fixes.length && far[i + 1] <= o.gone) if (far[++i] <= o.ring) last = i;
    const cameIn = first ? crossed(first - 1, first) : fixes[first].ts;
    const left = i + 1 < fixes.length;
    const wentOut = left ? crossed(last, last + 1) : null;
    const arrive = first ? cameIn + (o.ring / o.pace) * 1000 : cameIn;
    out.push({ arrive, depart: left ? wentOut - (o.ring / o.pace) * 1000 : null });
  }
  return out;
}
