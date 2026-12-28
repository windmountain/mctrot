// Where the trotter is at a moment, and where the camera can go. No drawing.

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
const DOORWAY = 2; // s to walk in, and again to walk out

// Where the trotter is: x and n on the ground, h up; dir is the way it faces, [x, n].
// since: s since arriving. left: s until leaving.
function inStore(stop, [x, n, h], since, left, s, indoors) {
  const [nx, nn] = stop.normal;
  const inside = Math.min(1, since / DOORWAY, left / DOORWAY);
  const leaving = since > left;
  return {
    x: x - nx * STEP_IN * inside,
    n: n - nn * STEP_IN * inside,
    h,
    s,
    stride: s + indoors + STEP_IN * (leaving ? 2 - inside : inside),
    dir: leaving ? [nx, nn] : [-nx, -nn],
    stop,
    visible: inside < 1,
    walking: inside < 1,
  };
}

function onTheWay(path, [x, n, h], s, first, last, indoors) {
  const back = pathPoint(path, Math.max(first, s - 1));
  const ahead = pathPoint(path, Math.min(last, s + 1));
  const d = Math.hypot(ahead[0] - back[0], ahead[1] - back[1]) || 1;
  return { x, n, h, s, stride: s + indoors, dir: [(ahead[0] - back[0]) / d, (ahead[1] - back[1]) / d], stop: null, visible: true, walking: true };
}

// The McDonald's the trotter is in, or else the next one on the way.
export const nextStop = ({ stops }, walker) => walker.stop ?? stops.find((stop) => stop.s > walker.s);

// Walls, for keeping the camera out of them.
export function wallGrid(size = 10) {
  const cells = new Map();
  const key = (i, j) => `${i},${j}`;
  return {
    // rings: lists of [x, n]
    add(rings, wanted = () => true) {
      for (const r of rings)
        for (let i = 0; i < r.length; i++) {
          const wall = [...r[i], ...r[(i + 1) % r.length]];
          for (let a = Math.floor(Math.min(wall[0], wall[2]) / size); a <= Math.floor(Math.max(wall[0], wall[2]) / size); a++)
            for (let b = Math.floor(Math.min(wall[1], wall[3]) / size); b <= Math.floor(Math.max(wall[1], wall[3]) / size); b++) {
              if (!wanted(key(a, b))) continue;
              if (!cells.has(key(a, b))) cells.set(key(a, b), []);
              cells.get(key(a, b)).push(wall);
            }
        }
    },
    // How much of the way from (x, n) to (x1, n1) is clear: 1 is all of it.
    clearTo(x, n, x1, n1) {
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
    },
  };
}

// ---------- a walk, planned or real ----------
const EVEN = 10; // s either side: GPS timing is jerky, a trotter isn't

// walk: { line: [[x, n, ts, onCurb]], stops: [{ store, name?, arrive, depart, away? }] }.
// A live one may end inside a McDonald's (depart is Infinity); away is the way
// they'll go from the door, [x, n], when the line doesn't show it yet.
// stores: the island's. height: (x, n, onCurb) => m. Gives { start, end,
// stops, path, at(ms) => where the trotter is }.
export function trackWalk({ line, stops: visits }, stores, height) {
  const path = [];
  const when = [];
  let s = 0;
  line.forEach(([x, n, ts, onCurb], i) => {
    const step = i ? Math.hypot(x - line[i - 1][0], n - line[i - 1][1]) : 0;
    if (i && step < 0.01) return void when.push([ts, s]); // standing still
    path.push([x, n, height(x, n, onCurb), (s += step)]);
    when.push([ts, s]);
  });
  // Up and down curbs over a stride or so, not in one frame.
  const h = path.map((p) => p[2]);
  path.forEach((p, i) => (p[2] = ((h[i - 1] ?? h[i]) + 2 * h[i] + (h[i + 1] ?? h[i])) / 4));

  const [start, end] = [when[0][0], when.at(-1)[0]];
  const metres = new Float64Array(Math.ceil((end - start) / 1000) + 1); // walked by each second
  for (let i = 0, k = 0; i < metres.length; i++) {
    const t = Math.min(end, start + i * 1000);
    while (k + 2 < when.length && when[k + 1][0] <= t) k++;
    const [[t0, s0], [t1, s1]] = [when[k], when[k + 1]];
    metres[i] = t1 > t0 ? s0 + (s1 - s0) * Math.max(0, Math.min(1, (t - t0) / (t1 - t0))) : s1;
  }
  const second = (ms) => Math.max(0, Math.min(metres.length - 1, (ms - start) / 1000));
  const stops = visits.map((v) => {
    const s = when.findLast(([ts]) => ts <= v.arrive)[1];
    metres.fill(s, Math.round(second(v.arrive)), Math.round(second(v.depart)) + 1); // at the door, to the second
    return { ...stores[v.store], ...(v.name && { name: v.name }), arrive: v.arrive, depart: v.depart, ...(v.away && { away: v.away }), s };
  });
  // Even the pace out from stop to stop, leaving each arrival when it was.
  let from = 0;
  for (const to of [...stops.flatMap((v) => [v.arrive, v.depart].map((ms) => Math.round(second(ms)))), metres.length - 1]) {
    for (let pass = 0; pass < 2; pass++) {
      const was = metres.slice(from, to + 1);
      const last = was.length - 1;
      // Past either end, the pace mirrors.
      const past = (i) => (i < 0 ? 2 * was[0] - was[Math.min(last, -i)] : i > last ? 2 * was[last] - was[Math.max(0, 2 * last - i)] : was[i]);
      for (let i = 1; i < last; i++) {
        let sum = 0;
        for (let k = -EVEN; k <= EVEN; k++) sum += past(i + k);
        metres[from + i] = Math.max(metres[from + i - 1], Math.min(was[last], sum / (2 * EVEN + 1)));
      }
    }
    from = to;
  }
  const at = (ms) => {
    const t = Math.max(start, Math.min(end, ms));
    const i = second(t);
    const a = Math.floor(i);
    const s = metres[a] + ((metres[a + 1] ?? metres[a]) - metres[a]) * (i - a);
    const done = stops.filter((v) => v.depart < t).length;
    const stop = stops.find((v) => v.arrive <= t && t <= v.depart);
    const spot = pathPoint(path, s);
    if (stop) return inStore(stop, spot, (t - stop.arrive) / 1000, (stop.depart - t) / 1000, s, 2 * STEP_IN * done);
    return onTheWay(path, spot, s, 0, path.at(-1)[3], 2 * STEP_IN * done);
  };
  return { start, end, stops, path, at };
}
