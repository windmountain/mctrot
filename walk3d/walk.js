// Where the trotter is at a moment, and where the camera can go. No drawing.

export const LEAD_SPEED = 1.5; // m/s, up to the first stop

// The planned walk as a list of [from ms, to ms, from metres, to metres].
export function timetable({ stops }) {
  const start = stops[0].arrive - (stops[0].s / LEAD_SPEED) * 1000;
  const legs = [{ from: start, to: stops[0].arrive, a: 0, b: stops[0].s }];
  stops.forEach((stop, i) => {
    legs.push({ from: stop.arrive, to: stop.depart, a: stop.s, b: stop.s, stop });
    const next = stops[i + 1];
    if (next) legs.push({ from: stop.depart, to: next.arrive, a: stop.s, b: next.s });
  });
  return { start, end: stops.at(-1).depart, legs };
}

function pathPoint(path, s) {
  let lo = 0;
  let hi = path.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (path[mid][3] <= s) lo = mid;
    else hi = mid;
  }
  const [a, b] = [path[lo], path[hi]];
  const t = Math.max(0, Math.min(1, (s - a[3]) / (b[3] - a[3] || 1)));
  return [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * t);
}

const STEP_IN = 2.6; // m from the pavement to out of sight indoors
const DOORWAY = 0.08; // share of a stop spent walking in, and again out

// x east, n north, h up; dir is the way the trotter faces, [east, north].
export function walkerAt(slice, table, ms) {
  const t = Math.max(table.start, Math.min(table.end, ms));
  const leg = table.legs.find((l) => t <= l.to) ?? table.legs.at(-1);
  const u = (t - leg.from) / (leg.to - leg.from);
  const s = leg.a + (leg.b - leg.a) * u;
  // Steps taken going in and out of the stops so far: walked, but not along the path.
  const indoors = 2 * STEP_IN * table.legs.filter((l) => l.stop && l.to <= leg.from).length;
  const [x, n, h] = pathPoint(slice.path, s);
  if (leg.stop) {
    const [nx, nn] = leg.stop.normal;
    const inside = Math.min(1, u / DOORWAY, (1 - u) / DOORWAY);
    const leaving = u > 0.5;
    return {
      x: x - nx * STEP_IN * inside,
      n: n - nn * STEP_IN * inside,
      h,
      s,
      stride: s + indoors + STEP_IN * (leaving ? 2 - inside : inside),
      dir: leaving ? [nx, nn] : [-nx, -nn],
      stop: leg.stop,
      visible: inside < 1,
      walking: inside < 1,
    };
  }
  const back = pathPoint(slice.path, Math.max(leg.a, s - 1));
  const ahead = pathPoint(slice.path, Math.min(leg.b, s + 1));
  const d = Math.hypot(ahead[0] - back[0], ahead[1] - back[1]) || 1;
  return { x, n, h, s, stride: s + indoors, dir: [(ahead[0] - back[0]) / d, (ahead[1] - back[1]) / d], stop: null, visible: true, walking: true };
}

// The McDonald's the trotter is in, or else the next one on the way.
export const nextStop = (slice, walker) => walker.stop ?? slice.stops.find((stop) => stop.s > walker.s);

// The walls near the walk, for keeping the camera out of them.
export function wallIndex(slice, size = 10, within = 40) {
  const near = new Set();
  const key = (i, j) => `${i},${j}`;
  const reach = Math.ceil(within / size);
  for (let p = 0; p < slice.path.length; p += 5) {
    const i = Math.floor(slice.path[p][0] / size);
    const j = Math.floor(slice.path[p][1] / size);
    for (let a = -reach; a <= reach; a++) for (let b = -reach; b <= reach; b++) near.add(key(i + a, j + b));
  }
  const cells = new Map();
  for (const { rings } of slice.buildings)
    for (const r of rings)
      for (let i = 0; i < r.length; i += 2) {
        const k = (i + 2) % r.length;
        const wall = [r[i], r[i + 1], r[k], r[k + 1]];
        for (let a = Math.floor(Math.min(wall[0], wall[2]) / size); a <= Math.floor(Math.max(wall[0], wall[2]) / size); a++)
          for (let b = Math.floor(Math.min(wall[1], wall[3]) / size); b <= Math.floor(Math.max(wall[1], wall[3]) / size); b++) {
            if (!near.has(key(a, b))) continue;
            if (!cells.has(key(a, b))) cells.set(key(a, b), new Set());
            cells.get(key(a, b)).add(wall);
          }
      }
  // How much of the way from (x, n) to (x1, n1) is clear: 1 is all of it.
  return (x, n, x1, n1) => {
    const dx = x1 - x;
    const dn = n1 - n;
    let clear = 1;
    for (let a = Math.floor(Math.min(x, x1) / size); a <= Math.floor(Math.max(x, x1) / size); a++)
      for (let b = Math.floor(Math.min(n, n1) / size); b <= Math.floor(Math.max(n, n1) / size); b++)
        for (const [ax, an, bx, bn] of cells.get(key(a, b)) ?? []) {
          const ex = bx - ax;
          const en = bn - an;
          const det = dx * en - dn * ex;
          if (Math.abs(det) < 1e-9) continue;
          const t = ((ax - x) * en - (an - n) * ex) / det;
          const u = ((ax - x) * dn - (an - n) * dx) / det;
          if (t >= 0 && t < clear && u >= 0 && u <= 1) clear = t;
        }
    return clear;
  };
}
