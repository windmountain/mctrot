// Tries snap.js on the Nov 21, 2026 walk, and draws it: baked/snap/index.html
//
//   node snap-nov21.mjs
//
// Needs baked/walkable.bin (walkable.mjs), baked/island/ (island.mjs) and the event's database,
// which also knows when each fix reached the server.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { deflateSync } from "node:zlib";
import { matchVisits, positionAt } from "../recorder/export/visits.ts";
import { placeAt, playhead } from "./delay.js";
import { createSnapper, KIND, project, settle, SNAP } from "./snap.js";

const here = (p) => new URL(p, import.meta.url);
export const ground = { ...JSON.parse(readFileSync(here("baked/walkable.json"), "utf8")), kind: readFileSync(here("baked/walkable.bin")) };
const day = "../recorder/export/zach-rose/2026-11-21/";
const { stores } = JSON.parse(readFileSync(here(`${day}route-plan.json`), "utf8"));
const db = new DatabaseSync(here("../recorder/recorder-redacted-2026-11-21.sqlite").pathname, { readOnly: true });
const rows = db.prepare("select ts, lat, lon, accuracy, received_at from points order by ts").all();
const doors = JSON.parse(readFileSync(here("baked/island/city.json"), "utf8")).stores.map((s) => ({ map: s.map.map((v) => v / 100), door: s.door.map((v) => v / 100) }));
const taps = db.prepare("select ts from visit_taps order by ts").all().map((r) => r.ts);

export const raw = rows.map((r) => ({ ts: r.ts, received: r.received_at, accuracy: r.accuracy, lat: r.lat, lon: r.lon, ...xy(r) }));
function xy({ lat, lon }) {
  const [x, y] = project(lat, lon);
  return { x, y };
}
const where = (ts) => {
  const i = raw.findIndex((f) => f.ts >= ts);
  return positionAt(raw[i - 1], raw[i], ts);
};
export const visits = matchVisits(taps, stores, where)
  .filter((v) => v.status === "matched")
  .map((v) => {
    const s = stores.find((s) => s.id === v.storeId);
    // Where the 3D walk has its door, so the track goes there.
    const p = xy(s);
    const i = doors.reduce((a, d, i) => (dist(d.map, [p.x, p.y]) < dist(doors[a].map, [p.x, p.y]) ? i : a), 0);
    return { ts: v.tapTs, name: s.name, x: doors[i].door[0], y: doors[i].door[1], store: i };
  });
// The walk is over at the last check-in; after it is standing about.
const good = raw.filter((f) => f.accuracy <= 50 && f.ts <= visits.at(-1).ts);
export const fixesWith = (useVisits) =>
  useVisits
    ? [...good, ...visits.map((v) => ({ ...v, received: v.ts, sigma: 8, vote: 1, sure: true, visit: true }))].sort((a, b) => a.ts - b.ts)
    : good;

function dist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}
const kindAt = ([x, y]) => ground.kind[Math.floor(ground.north - y) * ground.cols + Math.floor(x - ground.west)];
const spread = (v, q = [0.5, 0.9, 0.99, 1]) => {
  const s = [...v].sort((a, b) => a - b);
  return q.map((f) => +s[Math.floor(f * (s.length - 1))].toFixed(1)).join(" / ");
};
export function snap(fixes, options) {
  const s = createSnapper(ground, options);
  for (const f of fixes) s.add(f);
  return s;
}
const lengthOf = (pts) => pts.slice(1).reduce((a, p, i) => a + dist(pts[i], p), 0);

export function report(steps) {
  const out = {};
  const all = steps.flatMap((s) => s.points);
  out.km = +(steps.reduce((a, s) => a + lengthOf(s.points), 0) / 1000).toFixed(2);
  const share = {};
  for (const p of all) share[kindAt(p)] = (share[kindAt(p)] ?? 0) + 1;
  out.ground = Object.entries(KIND).map(([n, k]) => `${n} ${(((share[k] ?? 0) / all.length) * 100).toFixed(1)}%`).join(", ");
  out.moved = spread(steps.filter((s) => !s.fix.visit).map((s) => dist(s.points.at(-1), [s.fix.x, s.fix.y])));
  // Side of the street: goes onto the road and off it, away from corners.
  let jay = 0;
  let cross = 0;
  let run = [];
  for (const p of all) {
    const k = kindAt(p);
    if (k === KIND.road || k === KIND.crossing) run.push([p, k]);
    else if (run.length) {
      if (dist(run[0][0], run.at(-1)[0]) > 6) run.filter((q) => q[1] === KIND.road).length > run.length / 2 ? jay++ : cross++;
      run = [];
    }
  }
  out.crossings = `${cross} at corners, ${jay} mid-block`;
  // Over the road and straight back: a sign of the wrong side.
  out.back = [];
  let last = null;
  let onRoad = null;
  let walked = 0;
  for (const s of steps)
    s.points.forEach((p, i) => {
      if (i) walked += dist(p, s.points[i - 1]);
      const k = kindAt(p);
      const road = k === KIND.road || k === KIND.crossing;
      if (road) onRoad ??= { from: p, at: walked, ts: s.fix.ts };
      else if (onRoad) {
        if (dist(onRoad.from, p) > 6) {
          const c = { ...onRoad, to: p, end: walked };
          if (last && c.at - last.end < 120 && dist(last.from, c.to) < dist(last.from, last.to) + (c.at - last.end)) {
            // Opposite directions?
            const [ux, uy] = [last.to[0] - last.from[0], last.to[1] - last.from[1]];
            const [vx, vy] = [c.to[0] - c.from[0], c.to[1] - c.from[1]];
            if ((ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy)) < -0.8) out.back.push({ ts: c.ts, p: c.from, apart: c.at - last.end });
          }
          last = c;
        }
        onRoad = null;
      }
    });
  // Pace over at least 30 s.
  const paces = [];
  for (let i = 0, j = 0, d = 0; j < steps.length; j++) {
    if (j) d += lengthOf(steps[j].points);
    while (steps[j].fix.ts - steps[i + 1]?.fix.ts >= 30_000) d -= lengthOf(steps[++i].points);
    const t = (steps[j].fix.ts - steps[i].fix.ts) / 1000;
    if (t >= 30) paces.push([d / t, steps[i].fix.ts]);
  }
  out.pace = spread(paces.map((p) => p[0]));
  out.fast = paces.filter((p) => p[0] > 3.5).length + " of " + paces.length;
  out.paces = paces;
  return out;
}
export const clock = (ts) => new Date(ts).toLocaleTimeString("en-US", { timeZone: "America/New_York" });

// As the live page would have had it: at each minute, where the trotter was
// 20 minutes before, by the fixes received so far.
export function live(fixes, snapper, final, delay = 20 * 60_000) {
  const off = [];
  const starved = [];
  let minutes = 0;
  let n = 0;
  for (let now = fixes[0].ts + delay; now < fixes.at(-1).ts + delay; now += 60_000) {
    minutes++;
    while (n < fixes.length && fixes[n].received <= now) n++;
    let i = n - 1;
    if (i < 0 || (fixes[i].ts < now - delay && n < fixes.length)) starved.push(now);
    while (i > 0 && fixes[i].ts > now - delay) i--;
    if (i < 0) continue;
    const p = snapper.path(i, n)[0].points.at(-1);
    off.push([dist(p, final[i].points.at(-1)), fixes[i].ts, (fixes[n - 1].ts - fixes[i].ts) / 60_000]);
  }
  return { off, starved, minutes };
}
export { spread, dist, kindAt, lengthOf, SNAP };

// The day as the live page would have run it: at each delivery, the path given
// only the fixes the server had by then, from a little before the moment on
// show to the newest fix.
export function replay(fixes, snapper) {
  const deliveries = [];
  let at = 0;
  fixes.forEach((f, i) => {
    at = Math.max(at, f.received);
    if (deliveries.at(-1)?.at === at) deliveries.pop();
    deliveries.push({ at, until: f.ts, n: i + 1 });
  });
  const { start, shown } = playhead(deliveries, fixes[0].ts);
  const shownAt = (now) => shown[Math.max(0, Math.min(shown.length - 1, Math.floor((now - start) / 1000)))];
  const jumps = [];
  let before = null;
  for (const d of deliveries) {
    const from = shownAt(d.at) - 3 * 60_000;
    let i = d.n - 1;
    while (i > 0 && fixes[i].ts > from) i--;
    d.line = settle(ground, snapper.path(i, d.n));
    if (before) jumps.push([dist(placeAt(before, shownAt(d.at)), placeAt(d.line, shownAt(d.at))), d.at]);
    before = d.line;
  }
  return { start, deliveries, jumps, shown };
}

// ---------- the map ----------
const crcs = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
function png(size, pixels, palette) {
  const chunk = (type, body) => {
    const b = Buffer.concat([Buffer.alloc(4), Buffer.from(type), body, Buffer.alloc(4)]);
    b.writeUInt32BE(body.length, 0);
    let c = ~0;
    for (const v of b.subarray(4, -4)) c = crcs[(c ^ v) & 255] ^ (c >>> 8);
    b.writeUInt32BE(~c >>> 0, b.length - 4);
    return b;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 3, 0, 0, 0], 8);
  const lines = Buffer.alloc(size * (size + 1));
  for (let r = 0; r < size; r++) pixels.copy(lines, r * (size + 1) + 1, r * size, (r + 1) * size);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("PLTE", Buffer.from(palette.flat())), chunk("IDAT", deflateSync(lines)), chunk("IEND", Buffer.alloc(0))]);
}
function draw(steps, { back, paces, lived }) {
  const dir = here("baked/snap/");
  mkdirSync(dir, { recursive: true });
  const T = 512;
  const tiles = new Set();
  for (const f of raw)
    for (const i of [-250, 0, 250])
      for (const j of [-250, 0, 250]) tiles.add(`${Math.floor((f.x + i - ground.west) / T)}_${Math.floor((ground.north - f.y - j) / T)}`);
  const palette = [[226, 224, 218], [150, 150, 154], [250, 250, 248], [206, 206, 204], [190, 200, 212], [205, 220, 196]];
  for (const t of tiles) {
    const [c, r] = t.split("_").map(Number);
    const px = Buffer.alloc(T * T);
    for (let y = 0; y < T; y++)
      for (let x = 0; x < T; x++) {
        const [cc, rr] = [c * T + x, r * T + y];
        if (cc >= 0 && rr >= 0 && cc < ground.cols && rr < ground.rows) px[y * T + x] = ground.kind[rr * ground.cols + cc];
      }
    writeFileSync(new URL(`${t}.png`, dir), png(T, px, palette));
  }
  const at = ([x, y]) => [+(x - ground.west).toFixed(1), +(ground.north - y).toFixed(1)];
  const near = (ts) => at(steps.reduce((a, s) => (Math.abs(s.fix.ts - ts) < Math.abs(a.fix.ts - ts) ? s : a)).points.at(-1));
  const spots = [
    ...back.map((b) => ({ ts: b.ts, at: at(b.p), why: `Crosses and comes back within ${Math.round(b.apart)} m` })),
    ...paces.filter((p) => p[0] > 3.2).sort((a, b) => a[1] - b[1]).filter((p, i, a) => !i || p[1] - a[i - 1][1] > 60_000)
      .map((p) => ({ ts: p[1], at: near(p[1]), why: `Too fast: ${p[0].toFixed(1)} m/s for 30 s` })),
    ...steps.filter((s) => !s.fix.visit).map((s) => ({ s, d: dist(s.points.at(-1), [s.fix.x, s.fix.y]) })).filter((m) => m.d > 40)
      .filter((m, i, a) => !i || m.s.fix.ts - a[i - 1].s.fix.ts > 120_000)
      .map((m) => ({ ts: m.s.fix.ts, at: at(m.s.points.at(-1)), why: `GPS was ${Math.round(m.d)} m away` })),
  ].sort((a, b) => a.ts - b.ts).map((s) => ({ ...s, time: clock(s.ts) }));
  const data = {
    tiles: [...tiles], size: T, spots,
    raw: raw.map((f) => [...at([f.x, f.y]), f.ts, f.accuracy, f.received]),
    snapped: steps.map((s) => ({ ts: s.fix.ts, points: s.points.map(at) })),
    visits: visits.map((v) => ({ at: at([v.x, v.y]), name: v.name, ts: v.ts, time: clock(v.ts) })),
  };
  writeFileSync(new URL("data.json", dir), JSON.stringify(data));
  writeFileSync(new URL("live.json", dir), JSON.stringify({
    start: lived.start,
    deliveries: lived.deliveries.map((d) => ({ at: d.at, until: d.until, line: d.line.map((p) => [...at(p), Math.round(p[2])]) })),
  }));
  console.log(`  drawn: ${tiles.size} tiles, ${spots.length} spots to look at`);
}

if (process.argv[1] === here("snap-nov21.mjs").pathname) {
  console.log(`${raw.length} fixes, ${raw.length - good.length} worse than 50 m dropped; ${visits.length} visits matched`);
  let late = 0;
  for (let i = 1; i < raw.length; i++) if (raw[i].received < raw[i - 1].received) late++;
  console.log("received out of order:", late);
  const rawKm = good.slice(1).reduce((a, f, i) => a + dist([f.x, f.y], [good[i].x, good[i].y]), 0) / 1000;
  console.log("raw km", rawKm.toFixed(2), "in buildings", ((good.filter((f) => kindAt([f.x, f.y]) === 1).length / good.length) * 100).toFixed(0) + "%");
  for (const v of [false, true]) {
    const fixes = fixesWith(v);
    const t = performance.now();
    const s = snap(fixes);
    const rough = s.path();
    const t2 = performance.now();
    const line = settle(ground, rough);
    console.log(`settled in ${((performance.now() - t2) / 1000).toFixed(1)} s`);
    // Back into steps, for the same checks.
    let q = 0;
    const steps = rough.map((st, i) => {
      const n = st.points.length - (i ? 1 : 0);
      const points = [...(i ? [line[q - 1]] : []), ...line.slice(q, q + n)];
      q += n;
      return { fix: st.fix, points };
    });
    if (v) {
      const turn = (pts) => {
        let sum = 0;
        for (let i = 1; i + 1 < pts.length; i++) {
          const a = Math.atan2(pts[i][1] - pts[i - 1][1], pts[i][0] - pts[i - 1][0]);
          const b = Math.atan2(pts[i + 1][1] - pts[i][1], pts[i + 1][0] - pts[i][0]);
          sum += Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)));
        }
        return Math.round((sum * 180) / Math.PI / (lengthOf(pts) / 100));
      };
      const flat = rough.flatMap((s, i) => s.points.slice(i ? 1 : 0));
      console.log(`turning per 100 m: ${turn(flat)}° before, ${turn(line)}° after; before: ${JSON.stringify({ ...report(rough), paces: 0, back: 0 })}`);
    }
    const { paces, back, ...r } = report(steps);
    console.log(v ? "WITH VISITS" : "GPS ONLY", `${((performance.now() - t) / 1000).toFixed(1)} s`, r);
    const at = visits.map((q) => {
      let b = steps[0];
      for (const st of steps) if (Math.abs(st.fix.ts - q.ts) < Math.abs(b.fix.ts - q.ts)) b = st;
      return dist(b.points.at(-1), [q.x, q.y]);
    });
    console.log("  from store at check-in, m:", spread(at));
    console.log("  fastest:", paces.sort((a, b) => b[0] - a[0]).filter((p, i, a) => !a.slice(0, i).some((q) => Math.abs(q[1] - p[1]) < 120_000)).slice(0, 8).map((p) => `${clock(p[1])} ${p[0].toFixed(1)} m/s`).join(", "));
    const l = live(fixes, s, rough);
    console.log(`  live: off the final path by ${spread(l.off.map((o) => o[0]), [0.5, 0.9, 0.95, 0.99, 1])} m; ${l.starved.length} of ${l.minutes} minutes had no fixes yet`);
    console.log(`  over and back within 120 m: ${back.length}`);
    if (v) {
      console.log("  waiting for fixes at:", l.starved.map(clock).join(", "));
      const t3 = performance.now();
      const lived = replay(fixes, s);
      const { start, shown, jumps, deliveries } = lived;
      let waiting = 0;
      let behind = 0;
      shown.forEach((ts, i) => {
        const lag = start + i * 1000 - ts - 20 * 60_000;
        if (lag > 1000) i && ts === shown[i - 1] ? waiting++ : behind++;
      });
      console.log(`  replayed ${deliveries.length} deliveries in ${((performance.now() - t3) / 1000).toFixed(1)} s; waiting ${(waiting / 60).toFixed(0)} min, catching up ${(behind / 60).toFixed(0)} min; over at ${clock(start + shown.length * 1000)}`);
      console.log(`  jumps when new fixes change the path, m: ${spread(jumps.map((j) => j[0]), [0.5, 0.9, 0.95, 0.99, 1])}; over 3 m: ${jumps.filter((j) => j[0] > 3).map((j) => `${clock(j[1])} ${j[0].toFixed(0)} m`).join(", ")}`);
      draw(steps, { back, paces, lived });
    }
  }
}
