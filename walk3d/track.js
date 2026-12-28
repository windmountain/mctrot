// From GPS and the stops to a walk: the way between them on the sidewalks, from
// door to door. No browser or Node parts: walk-track.mjs runs it over a whole
// day, and the recorder (recorder/api/src/walk.ts) a bit at a time.
import { createSnapper, goRound, KIND, settle } from "./snap.js";

const NEAR = 60_000; // ms either side of a stop, where GPS gets worse
const GOOD = 30; // m of accuracy it takes to be believed there
const ANY = 50; // and anywhere else
const CURB = [KIND.sidewalk, KIND.park, KIND.building];

// fixes: [{ ts, x, y, accuracy }] in time order. stops: from stops.js, in order.
// doors: [[x, y]] by store. pin: { ts, x, y }, where it has to carry on from.
// Gives [[x, y, ts, on a sidewalk?]], standing at the door from each arrival
// until the trotter's out; it ends at a stop they haven't left.
export function trackOf(ground, fixes, stops, doors, pin = null) {
  const since = pin?.ts ?? -Infinity;
  const during = (f, s, spare) => f.ts > s.arrive - spare && f.ts < (s.depart ?? Infinity) + spare;
  const sure = (ts, [x, y]) => ({ ts, x, y, sigma: 1, vote: 1, sure: true });
  const known = [
    ...fixes.filter((f) => f.ts > since && (f.accuracy ?? 0) <= ANY && !stops.some((s) => during(f, s, 0) || ((f.accuracy ?? 0) > GOOD && during(f, s, NEAR)))),
    ...stops.flatMap((s) => [s.arrive, s.depart].filter((ts) => ts !== null && ts > since).map((ts) => sure(ts, doors[s.store]))),
  ].sort((a, b) => a.ts - b.ts);
  if (pin) known.unshift(sure(pin.ts, [pin.x, pin.y]));
  const snapper = createSnapper(ground);
  for (const f of known) snapper.add(f);
  const steps = snapper.path();
  if (pin) steps[0].points = [[pin.x, pin.y]]; // there exactly, not the middle of its square
  const line = settle(ground, steps);

  const out = pin ? [[pin.x, pin.y, pin.ts]] : [];
  let from = since;
  for (const s of stops) {
    if (s.depart !== null && s.depart <= from) continue;
    if (s.arrive > from) out.push(...line.filter((p) => p[2] > from && p[2] < s.arrive), [...doors[s.store], s.arrive]);
    from = s.depart ?? Infinity;
    if (s.depart !== null) out.push([...doors[s.store], s.depart]);
  }
  out.push(...line.filter((p) => p[2] > from));
  return goRound(ground, out).map(([x, y, ts]) => [x, y, ts, CURB.includes(ground.kind[Math.floor(ground.north - y) * ground.cols + Math.floor(x - ground.west)]) ? 1 : 0]);
}
