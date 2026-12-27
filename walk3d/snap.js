// Snaps a GPS track to where a person can walk. No browser or Node parts, so
// the live page and the archive can both run it.
//
// It finds the one path through every fix that costs least, all told: walking
// costs its length times how unlikely the ground is, and passing a fix at a
// distance costs more the farther off it is. (A Viterbi search, where each
// step is a shortest-path search from everywhere the trotter might have been.)

// Local metres, turned to Manhattan's streets: x runs crosstown and y uptown,
// so walls, curbs and straight walks line up with the grid's squares.
// PIPELINE is the same thing for GDAL.
const TURN = 29; // degrees clockwise from north that the avenues run
const LAT0 = 40.79;
const LON0 = -73.965;
const R = 6_378_137;
const RAD = Math.PI / 180;
const [SIN, COS] = [Math.sin(TURN * RAD), Math.cos(TURN * RAD)];
export const PIPELINE = `+proj=pipeline +step +proj=unitconvert +xy_in=deg +xy_out=rad +step +proj=eqc +lat_ts=${LAT0} +lat_0=${LAT0} +lon_0=${LON0} +R=${R} +step +proj=affine +s11=${COS} +s12=${-SIN} +s21=${SIN} +s22=${COS}`;
export function project(lat, lon) {
  const east = (lon - LON0) * RAD * R * Math.cos(LAT0 * RAD);
  const north = (lat - LAT0) * RAD * R;
  return [east * COS - north * SIN, east * SIN + north * COS];
}

export const KIND = { other: 0, building: 1, sidewalk: 2, road: 3, crossing: 4, park: 5 };

export const SNAP = {
  // Cost of a metre, by KIND.
  ground: { [KIND.other]: 4, [KIND.building]: Infinity, [KIND.sidewalk]: 1, [KIND.road]: 4, [KIND.crossing]: 1.5, [KIND.park]: 1.3 },
  metre: 0.1, // what a metre of good sidewalk costs, against the fixes
  sigma: 15, // m: how far off a fix usually is
  usual: 14, // m: the accuracy a phone reports when all is well; worse counts for less
  far: 3, // sigmas: past this a fix is just wrong, and being farther costs little more
  every: 8, // s: fixes closer together than this share one vote, as they err together
  reach: 70, // m around a fix to search
  cell: 2, // m
  hug: 1.6, // times the cost, for a square right beside a building
  // Smoothing: how hard each point is drawn to its neighbours, and to the GPS.
  stiff: 0.5,
  pull: 0.004,
  passes: 400,
  clear: 1, // m to keep from buildings, wherever there's room
};

const heapPush = (h, cost, id) => {
  let i = h.n++;
  while (i) {
    const p = (i - 1) >> 1;
    if (h.cost[p] <= cost) break;
    h.cost[i] = h.cost[p];
    h.id[i] = h.id[p];
    i = p;
  }
  h.cost[i] = cost;
  h.id[i] = id;
};
const heapPop = (h) => {
  const top = h.id[0];
  const cost = h.cost[--h.n];
  const id = h.id[h.n];
  let i = 0;
  for (;;) {
    let k = 2 * i + 1;
    if (k >= h.n) break;
    if (k + 1 < h.n && h.cost[k + 1] < h.cost[k]) k++;
    if (h.cost[k] >= cost) break;
    h.cost[i] = h.cost[k];
    h.id[i] = h.id[k];
    i = k;
  }
  h.cost[i] = cost;
  h.id[i] = id;
  return top;
};

// ground: { west, north, cols, rows, kind } as walkable.mjs bakes it.
// add() takes fixes one at a time, { ts, x, y, accuracy? }, in time order, or
// { ts, x, y, sigma, sure: true } for a check-in, which is never just wrong;
// path() is the best path given every fix so far.
export function createSnapper(ground, options = {}) {
  const o = { ...SNAP, ...options };
  const { cell } = o;
  const layers = [];

  // A cell's cost: a building if at least half of it is; otherwise its mean.
  const costs = new Map();
  const costOf = (c, r) => {
    const key = r * 100_000 + c;
    let v = costs.get(key);
    if (v !== undefined) return v;
    let sum = 0;
    let open = 0;
    for (let i = 0; i < cell; i++)
      for (let j = 0; j < cell; j++) {
        const [cc, rr] = [c * cell + i, r * cell + j];
        if (cc < 0 || rr < 0 || cc >= ground.cols || rr >= ground.rows) continue;
        const g = o.ground[ground.kind[rr * ground.cols + cc]];
        if (g < Infinity) (sum += g), open++;
      }
    v = open * 2 > cell * cell ? (sum / open) * o.metre * cell : Infinity;
    if (v < Infinity) {
      let beside = open < cell * cell;
      for (let i = -1; i <= cell && !beside; i++)
        for (let j = -1; j <= cell && !beside; j++) beside = ground.kind[(r * cell + j) * ground.cols + c * cell + i] === KIND.building;
      if (beside) v *= o.hug;
    }
    costs.set(key, v);
    return v;
  };
  const middle = (c, r) => [ground.west + (c + 0.5) * cell, ground.north - (r + 0.5) * cell];

  function add(fix) {
    const before = layers.at(-1);
    const fc = Math.floor((fix.x - ground.west) / cell);
    const fr = Math.floor((ground.north - fix.y) / cell);
    const reach = Math.ceil(o.reach / cell);
    // The window: around this fix, and everywhere the last one left us.
    let [c0, c1, r0, r1] = [fc - reach, fc + reach, fr - reach, fr + reach];
    if (before) {
      c0 = Math.min(c0, before.pc - reach);
      c1 = Math.max(c1, before.pc + reach);
      r0 = Math.min(r0, before.pr - reach);
      r1 = Math.max(r1, before.pr + reach);
    }
    const cols = c1 - c0 + 1;
    const rows = r1 - r0 + 1;
    const total = new Float32Array(cols * rows).fill(Infinity);
    const came = new Int32Array(cols * rows).fill(-1); // a cell here, or -2 - a cell in the layer before
    const cost = new Float32Array(cols * rows);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) cost[r * cols + c] = costOf(c0 + c, r0 + r);

    if (before) {
      const size = cols * rows * 4;
      const h = { n: 0, cost: new Float32Array(size), id: new Int32Array(size) };
      for (let r = 0; r < before.rows; r++)
        for (let c = 0; c < before.cols; c++) {
          const k = r * before.cols + c;
          const [cc, rr] = [before.c0 + c - c0, before.r0 + r - r0];
          if (!(before.total[k] < Infinity) || cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue;
          const m = rr * cols + cc;
          total[m] = before.total[k];
          came[m] = -2 - k;
          heapPush(h, total[m], m);
        }
      const done = new Uint8Array(cols * rows);
      while (h.n) {
        const k = heapPop(h);
        if (done[k]) continue;
        done[k] = 1;
        const c = k % cols;
        const r = (k - c) / cols;
        for (let i = -1; i <= 1; i++)
          for (let j = -1; j <= 1; j++) {
            if ((!i && !j) || c + i < 0 || r + j < 0 || c + i >= cols || r + j >= rows) continue;
            const m = k + j * cols + i;
            if (done[m] || cost[m] === Infinity) continue;
            // No squeezing diagonally between two buildings.
            if (i && j && (cost[k + i] === Infinity || cost[k + j * cols] === Infinity)) continue;
            const d = total[k] + ((cost[k] + cost[m]) / 2) * (i && j ? Math.SQRT2 : 1);
            if (d < total[m]) {
              total[m] = d;
              came[m] = k;
              if (h.n < size) heapPush(h, d, m);
            }
          }
      }
    }

    // How well each place fits the fix.
    const sigma = fix.sigma ?? o.sigma * Math.max(1, (fix.accuracy ?? 0) / o.usual) ** 2;
    const far = fix.sure ? Infinity : o.far;
    const vote = fix.vote ?? (before ? Math.min(1, (fix.ts - before.fix.ts) / 1000 / o.every) : 1);
    let best = Infinity;
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const k = r * cols + c;
        if (cost[k] === Infinity) {
          total[k] = Infinity;
          continue;
        }
        const [x, y] = middle(c0 + c, r0 + r);
        const z = Math.hypot(x - fix.x, y - fix.y) / sigma;
        const miss = z < far ? (z * z) / 2 : (far * far) / 2 + (z - far) * 0.5;
        total[k] = (before ? total[k] : 0) + vote * miss;
        if (total[k] < best) best = total[k];
      }
    // The window moves with the best guess, not with a stray fix.
    let at = 0;
    for (let k = 0; k < total.length; k++) {
      total[k] -= best;
      if (total[k] === 0) at = k;
      if (total[k] > 60) total[k] = Infinity; // out of the running
    }
    const pc = c0 + (at % cols);
    const pr = r0 + Math.floor(at / cols);
    layers.push({ fix, c0, r0, cols, rows, total, came, at, pc, pr });
  }

  // [{ fix, points }]: points lead from the fix before to this one, [x, y].
  // Given `upto`, it's the best path as of that many fixes.
  function path(from = 0, upto = layers.length) {
    const steps = [];
    let k = layers[upto - 1]?.at;
    for (let i = upto - 1; i >= from; i--) {
      const l = layers[i];
      const points = [];
      while (k >= 0) {
        points.push(middle(l.c0 + (k % l.cols), l.r0 + Math.floor(k / l.cols)));
        k = l.came[k];
      }
      steps.push({ fix: l.fix, points: points.reverse() });
      if (k !== -1) k = -2 - k;
    }
    return steps.reverse();
  }
  return { add, path };
}

// The path above steps from square to square, so it zigzags. This lets it go
// slack and settle: straight where it can be, drawn toward where the GPS was,
// and never onto worse ground than it was on (off the sidewalk, into a wall).
// Takes path()'s steps; returns [x, y, ts], a point every couple of metres.
export function settle(ground, steps, options = {}) {
  const o = { ...SNAP, ...options };
  const costAt = (x, y) => {
    const c = Math.floor(x - ground.west);
    const r = Math.floor(ground.north - y);
    return c < 0 || r < 0 || c >= ground.cols || r >= ground.rows ? Infinity : o.ground[ground.kind[r * ground.cols + c]];
  };
  const x = [];
  const y = [];
  const ts = [];
  const goal = []; // where the GPS was then
  steps.forEach(({ fix, points }, i) => {
    const from = steps[i - 1]?.fix ?? fix;
    const n = points.length - 1;
    points.forEach((p, k) => {
      if (i && !k) return; // the last step's end
      const f = n ? k / n : 1;
      x.push(p[0]);
      y.push(p[1]);
      ts.push(from.ts + (fix.ts - from.ts) * f);
      goal.push([from.x + (fix.x - from.x) * f, from.y + (fix.y - from.y) * f]);
    });
  });
  // How far (px, py) is from the nearest building, as far as it matters, and
  // which way is away from it. A square's building may reach most of a metre
  // past the square's middle, hence the margin.
  const enough = o.clear + 1.0;
  const away = [0, 0];
  const room = (px, py) => {
    const c = Math.floor(px - ground.west);
    const r = Math.floor(ground.north - py);
    let best = enough;
    away[0] = away[1] = 0;
    for (let i = -2; i <= 2; i++)
      for (let j = -2; j <= 2; j++) {
        if (ground.kind[(r + j) * ground.cols + c + i] !== KIND.building) continue;
        const dx = px - (ground.west + c + i + 0.5);
        const dy = py - (ground.north - r - j - 0.5);
        const d = Math.hypot(dx, dy);
        if (d < best) (best = d), (away[0] = dx / (d || 1)), (away[1] = dy / (d || 1));
      }
    return best;
  };
  const limit = x.map((v, i) => costAt(v, y[i]));
  const pull = goal.map((g, i) => (Math.hypot(g[0] - x[i], g[1] - y[i]) > o.far * o.sigma ? 0 : o.pull));
  for (let pass = 0; pass < o.passes; pass++)
    for (let i = 1; i < x.length - 1; i++) {
      let dx = o.stiff * ((x[i - 1] + x[i + 1]) / 2 - x[i]) + pull[i] * (goal[i][0] - x[i]);
      let dy = o.stiff * ((y[i - 1] + y[i + 1]) / 2 - y[i]) + pull[i] * (goal[i][1] - y[i]);
      const now = room(x[i], y[i]);
      const push = Math.min(0.3, enough - now);
      dx += push * away[0];
      dy += push * away[1];
      // If the way is blocked, slide along whatever's there.
      for (const [a, b] of [[dx, dy], [dx, 0], [0, dy]]) {
        const cost = costAt(x[i] + a, y[i] + b);
        if (cost > limit[i] || room(x[i] + a, y[i] + b) < Math.min(now, enough) - 1e-3) continue;
        x[i] += a;
        y[i] += b;
        limit[i] = Math.max(cost, 1.5); // crossings and sidewalks are as good as each other
        break;
      }
    }
  return x.map((v, i) => [v, y[i], ts[i]]);
}

// Settling can leave two points far enough apart that the straight line
// between them cuts through a building. This leads those round it. Takes and
// returns [x, y, ts]; what's added is spread evenly in time.
export function goRound(ground, line) {
  const MARGIN = 0.5; // m to keep clear, except right at either end
  const built = (x, y) => ground.kind[Math.floor(ground.north - y) * ground.cols + Math.floor(x - ground.west)] === KIND.building;
  const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const clear = (a, b, margin) => {
    const d = dist(a, b);
    for (let m = 0.2; m < d; m += 0.2) {
      const [x, y] = [a[0] + ((b[0] - a[0]) * m) / d, a[1] + ((b[1] - a[1]) * m) / d];
      const r = Math.min(margin, m, d - m) * 0.7;
      if (built(x, y) || (r > 0 && (built(x + r, y + r) || built(x - r, y + r) || built(x + r, y - r) || built(x - r, y - r)))) return false;
    }
    return true;
  };
  function round(a, b) {
    for (const spare of [15, 60, 150]) {
      const [west, north] = [Math.floor(Math.min(a[0], b[0])) - spare, Math.ceil(Math.max(a[1], b[1])) + spare];
      const cols = Math.ceil(Math.abs(a[0] - b[0])) + 2 * spare + 2;
      const rows = Math.ceil(Math.abs(a[1] - b[1])) + 2 * spare + 2;
      const cell = ([x, y]) => Math.floor(north - y) * cols + Math.floor(x - west);
      const middle = (k) => [west + (k % cols) + 0.5, north - Math.floor(k / cols) - 0.5];
      const [from, to] = [cell(a), cell(b)];
      const wall = Uint8Array.from({ length: cols * rows }, (_, k) => (k !== from && k !== to && built(...middle(k)) ? 1 : 0));
      const total = new Float64Array(cols * rows).fill(Infinity);
      const came = new Int32Array(cols * rows).fill(-1);
      const done = new Uint8Array(cols * rows);
      const h = { n: 0, cost: new Float32Array(cols * rows * 8), id: new Int32Array(cols * rows * 8) };
      total[from] = 0;
      heapPush(h, 0, from);
      while (h.n && !done[to]) {
        const k = heapPop(h);
        if (done[k]) continue;
        done[k] = 1;
        const [c, r] = [k % cols, Math.floor(k / cols)];
        for (let i = -1; i <= 1; i++)
          for (let j = -1; j <= 1; j++) {
            if ((!i && !j) || c + i < 1 || r + j < 1 || c + i >= cols - 1 || r + j >= rows - 1) continue;
            const m = k + j * cols + i;
            if (wall[m] || (i && j && (wall[k + i] || wall[k + j * cols]))) continue; // no squeezing past corners
            const beside = wall[m - 1] || wall[m + 1] || wall[m - cols] || wall[m + cols];
            const d = total[k] + Math.hypot(i, j) * (beside ? 2 : 1);
            if (d < total[m]) (total[m] = d), (came[m] = k), heapPush(h, d, m);
          }
      }
      if (!done[to]) continue;
      const way = [b];
      for (let k = came[to]; k !== from && k !== -1; k = came[k]) way.push(middle(k));
      way.push(a);
      way.reverse();
      // Straight wherever nothing's in the way.
      const out = [];
      for (let i = 0; i < way.length - 1; ) {
        let j = way.length - 1;
        while (j > i + 1 && !clear(way[i], way[j], MARGIN)) j--;
        if (j < way.length - 1) out.push(way[j]);
        i = j;
      }
      return out;
    }
    return []; // shut in: nothing better to do
  }
  return line.flatMap((b, i) => {
    const a = line[i - 1];
    if (!a || clear(a, b, 0)) return [b];
    const way = round(a, b);
    const all = [a, ...way, b];
    const far = all.reduce((s, p, k) => (k ? [...s, s[k - 1] + dist(all[k - 1], p)] : [0]), []);
    return [...way.map((p, k) => [p[0], p[1], a[2] + ((b[2] - a[2]) * far[k + 1]) / far.at(-1)]), b];
  });
}
