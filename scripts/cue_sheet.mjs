// Turn-by-turn directions for a route: output/cue-sheet.html, to print or to
// keep on a phone (it's one file and needs no signal).
//
//   node scripts/cue_sheet.mjs [route.gpx] [out.html]
//
// The route is the simulator's GPX (default recorder/route-plan.gpx). Its line
// has no street names, so each bit of it is matched to the street it runs
// along in data/street-centerline.geojson; where the name changes is a turn.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { project } from "../walk3d/snap.js";

const root = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export const CUES = {
  step: 5, // m between the places along the way that get a street
  reach: 40, // m from the middle of a street that can still be walking along it
  off: 14, // m: about where its sidewalks are; nearer than that is all the same
  askew: 6, // cost of going straight across a street, against along it
  change: 9, // cost of changing streets
  least: 35, // m: less than this along a street is only crossing it, or a corner
};

// ---------- street names ----------
const ORDINAL = (n) => `${n}${n % 100 > 10 && n % 100 < 14 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
const KNOWN = {
  "AVE OF THE AMERICAS": "6th Ave", "FASHION AVE": "7th Ave", "DR M L KING JR BLVD": "W 125th St", "DR MARTIN LUTHER KING JR BLVD": "W 125th St",
  "MARTIN LUTHER KING JR BLVD": "W 125th St", "ADAM CLAYTON POWELL JR BLVD": "Adam Clayton Powell Jr Blvd", "ST NICHOLAS AVE": "St. Nicholas Ave",
  "MAC DOUGAL ST": "MacDougal St", "CORTLANDT ALY": "Cortlandt Alley", "COLUMBUS CIR": "Columbus Circle",
  "MALCOLM X BLVD": "Malcolm X Blvd (Lenox)", "LENOX AVE": "Malcolm X Blvd (Lenox)", "FREDERICK DOUGLASS BLVD": "Frederick Douglass Blvd", "UNION SQ W": "Union Sq West", "UNION SQ E": "Union Sq East",
};
export function streetName(raw) {
  const name = raw.replace(/\s+/g, " ").trim();
  if (KNOWN[name]) return KNOWN[name];
  return name.split(" ").map((w) => (/^\d+$/.test(w) ? ORDINAL(+w) : w[0] + w.slice(1).toLowerCase())).join(" ");
}
// Not for walking along: highways and ramps, tunnels, ferries, driveways.
const WALKED = new Set(["1", "2", "3", "6", "7", "10", "13"]);
const UNNAMED = /CONNECTOR|DRIVEWAY|ALLEY|ENTRANCE|EXIT|\b(EN|ET|RP)\b|PEDESTRIAN PATH|PATH LINK|ED KOCH|BRIDGE/;

// Every street's pieces, as [{ name, a, b }] in metres, and quick to look up.
export function streetMap(features) {
  const cells = new Map();
  const key = (x, y) => `${Math.floor(x / 50)}_${Math.floor(y / 50)}`;
  const pieces = [];
  for (const { properties: p, geometry: g } of features) {
    if (p.boroughcode !== "1" || p.nonped === "V" || !WALKED.has(p.rw_type) || !p.full_street_name || UNNAMED.test(p.full_street_name)) continue;
    for (const line of g.type === "LineString" ? [g.coordinates] : g.coordinates) {
      const points = line.map(([lon, lat]) => project(lat, lon));
      const ends = [points[0], points.at(-1)].map((q) => q.map(Math.round).join());
      for (let i = 1; i < points.length; i++) {
        const piece = { name: streetName(p.full_street_name), a: points[i - 1], b: points[i], ends: [i === 1 ? ends[0] : null, i === points.length - 1 ? ends[1] : null] };
        pieces.push(piece);
        const [w, e] = [Math.min(piece.a[0], piece.b[0]) - 50, Math.max(piece.a[0], piece.b[0]) + 50];
        const [s, n] = [Math.min(piece.a[1], piece.b[1]) - 50, Math.max(piece.a[1], piece.b[1]) + 50];
        for (let x = w; x <= e + 50; x += 50) for (let y = s; y <= n + 50; y += 50) {
          const k = key(Math.min(x, e), Math.min(y, n));
          if (!cells.has(k)) cells.set(k, new Set());
          cells.get(k).add(piece);
        }
      }
    }
  }
  // Which streets meet at each corner.
  const corners = new Map();
  for (const { name, a, b, ends } of pieces)
    [a, b].forEach((p, i) => {
      if (!ends[i]) return;
      if (!corners.has(ends[i])) corners.set(ends[i], { at: p, names: new Set() });
      corners.get(ends[i]).names.add(name);
    });
  return { near: ([x, y]) => cells.get(key(x, y)) ?? [], corners: [...corners.values()].filter((c) => c.names.size > 1) };
}
function closest({ a, b }, p) {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return [a[0] + dx * t, a[1] + dy * t];
}

// ---------- which street, when ----------
// line: [[x, y]]. Gives [{ name, points }]: the streets walked along, in order.
export function alongStreets(line, streets, options = {}) {
  const o = { ...CUES, ...options };
  const at = [line[0]];
  for (let i = 1; i < line.length; i++) {
    const n = Math.max(1, Math.round(dist(line[i - 1], line[i]) / o.step));
    for (let k = 1; k <= n; k++) at.push([0, 1].map((j) => line[i - 1][j] + ((line[i][j] - line[i - 1][j]) * k) / n));
  }
  // The names that cost least all told: being on each at each place, and changing.
  let best = new Map();
  const came = [];
  at.forEach((p, i) => {
    const [q, r] = [at[Math.max(0, i - 2)], at[Math.min(at.length - 1, i + 2)]];
    const long = dist(q, r) || 1;
    const go = [(r[0] - q[0]) / long, (r[1] - q[1]) / long];
    const here = new Map([["", 7]]); // no street at all: a plaza, a path
    for (const s of streets.near(p)) {
      const d = dist(closest(s, p), p);
      if (d > o.reach) continue;
      const len = dist(s.a, s.b) || 1;
      const across = Math.abs((go[0] * (s.b[1] - s.a[1]) - go[1] * (s.b[0] - s.a[0])) / len);
      const cost = Math.max(0, d - o.off) / 5 + o.askew * across;
      if (cost < (here.get(s.name) ?? Infinity)) here.set(s.name, cost);
    }
    const cheapest = [...best].reduce((m, e) => (e[1] < m[1] ? e : m), ["", Infinity]);
    const next = new Map();
    const from = new Map();
    for (const [name, cost] of here) {
      const stay = best.get(name) ?? Infinity;
      const move = cheapest[1] + o.change;
      from.set(name, i && stay > move ? cheapest[0] : name);
      next.set(name, cost + (i ? Math.min(stay, move) : 0));
    }
    came.push(from);
    best = next;
  });
  let name = [...best].reduce((m, e) => (e[1] < m[1] ? e : m))[0];
  const names = [];
  for (let i = at.length - 1; i >= 0; i--) (names[i] = name), (name = came[i].get(name));

  let runs = [];
  at.forEach((p, i) => {
    if (runs.at(-1)?.name === names[i]) runs.at(-1).points.push(p);
    else runs.push({ name: names[i], points: [...(i ? [at[i - 1]] : []), p] });
  });
  // Corners and crossings aren't streets walked along.
  for (;;) {
    const short = runs.map((r, i) => [lengthOf(r.points), i]).filter(([m]) => m < o.least).sort((a, b) => a[0] - b[0])[0];
    if (!short || runs.length === 1) break;
    const [, i] = short;
    const into = i ? runs[i - 1] : runs[1];
    if (i) into.points.push(...runs[i].points.slice(1));
    else into.points.unshift(...runs[0].points.slice(0, -1));
    runs.splice(i, 1);
    runs = runs.reduce((out, r) => (out.at(-1)?.name === r.name ? out.at(-1).points.push(...r.points.slice(1)) : out.push(r), out), []);
  }
  return runs;
}
// One street to walk along: E 47th St becomes W 47th St at 5th Ave, and a
// street that stops for a plaza or a playground carries on after it.
const plain = (name) => name.replace(/^[EW] (?=\d)/, "");
export function joined(runs) {
  const out = [];
  runs.forEach((r, i) => {
    const last = out.at(-1);
    const next = runs[i + 1];
    if (last && plain(last.name) === plain(r.name)) {
      if (last.name !== r.name) last.name = plain(r.name);
      last.points.push(...r.points.slice(1));
      last.was.push(r.name);
    } else if (last && !r.name && ((next && plain(next.name) === plain(last.name)) || lengthOf(r.points) < 60)) last.points.push(...r.points.slice(1));
    else out.push({ ...r, points: [...r.points], was: [r.name] });
  });
  return out;
}
// The nearest place to p where two streets cross.
const crossing = (r, s, p, { corners }) =>
  corners.filter((c) => r.was.some((n) => c.names.has(n)) && s.was.some((n) => c.names.has(n))).map((c) => c.at).sort((a, b) => dist(a, p) - dist(b, p))[0];
// The line may run between two streets, as under the Queensboro Bridge: a
// street that doesn't meet the one after it, when the one before does, is
// really that next one.
export function connected(runs, streets) {
  const out = [];
  runs.forEach((r) => {
    const [before, last] = [out.at(-2), out.at(-1)];
    if (before?.name && last.name && r.name && !crossing(last, r, r.points[0], streets)) {
      const at = crossing(before, r, before.points.at(-1), streets);
      if (at && dist(at, before.points.at(-1)) < 100) {
        before.points.push(at);
        out[out.length - 1] = { ...r, points: [at, ...last.points.slice(1), ...r.points.slice(1)] };
        return;
      }
    }
    out.push(r);
  });
  return out;
}
const lengthOf = (pts) => pts.reduce((m, p, i) => (i ? m + dist(pts[i - 1], p) : 0), 0);

// ---------- directions ----------
// The grid is turned so that y is uptown and x is toward the East River.
const way = ([x, y]) => (Math.abs(y) >= Math.abs(x) ? (y > 0 ? "uptown" : "downtown") : x > 0 ? "east" : "west");
// Which way a run goes where it starts, and where it ends, away from its corners.
function headings({ points }) {
  const long = lengthOf(points);
  const spot = (m) => {
    for (let i = 1, s = 0; i < points.length; i++) if ((s += dist(points[i - 1], points[i])) >= m) return points[i];
    return points.at(-1);
  };
  const [skip, take] = [Math.min(20, long / 4), Math.min(60, long / 2)];
  const between = (a, b) => [spot(b)[0] - spot(a)[0], spot(b)[1] - spot(a)[1]];
  return { first: between(skip, skip + take), last: between(long - skip - take, long - skip), whole: between(0, long) };
}
const back = (run) => {
  const { first, last } = headings(run);
  return first[0] * last[0] + first[1] * last[1] < -0.5 * Math.hypot(...first) * Math.hypot(...last);
};
export function turnOf(from, to) {
  const deg = (Math.atan2(from[0] * to[1] - from[1] * to[0], from[0] * to[0] + from[1] * to[1]) * 180) / Math.PI; // + is left
  if (Math.abs(deg) < 22) return "Continue";
  const side = deg > 0 ? "left" : "right";
  if (Math.abs(deg) > 150) return "Turn back";
  return Math.abs(deg) < 50 ? `Bear ${side}` : side === "left" ? "Left" : "Right";
}
// Corners passed on the way along a street, its last one too: [{ at, m, names }],
// m along it.
function passing(run, streets) {
  const passed = [];
  let m = 0;
  run.points.forEach((p, i) => {
    if (i) m += dist(run.points[i - 1], p);
    for (const c of streets.corners) if (run.was.some((n) => c.names.has(n)) && Math.abs(c.at[0] - p[0]) < 25 && Math.abs(c.at[1] - p[1]) < 25 && dist(c.at, p) < 25) {
      const was = passed.find((q) => dist(q.at, c.at) < 40);
      const names = [...c.names].filter((n) => !run.was.includes(n));
      if (was) was.names.push(...names.filter((n) => !was.names.includes(n)));
      else if (names.length) passed.push({ at: c.at, m, names });
    }
  });
  // The corner it starts from isn't one passed.
  return passed.filter((c) => c.m > 30);
}

// line: the way from one stop to the next. door: the next one's, as [x, y].
export function directions(line, door, streets) {
  const runs = connected(joined(alongStreets(line, streets)), streets);
  const cues = runs.map((run, i) => {
    const h = headings(run);
    const before = i ? headings(runs[i - 1]).last : null;
    return { turn: before ? turnOf(before, h.first) : "Start", name: run.name, way: way(h.whole), metres: lengthOf(run.points), blocks: run.name ? passing(run, streets).length : 0 };
  });
  // Which side of the last street it's on, going that way. The line may pass
  // it to cross over, and come back: that's still the way it was going.
  const last = runs.at(-1);
  const end = last.points.at(-1);
  let go = headings(last).last;
  if (back(last)) {
    go = headings(last).first;
    Object.assign(cues.at(-1), { way: way(go), metres: dist(last.points[0], end), blocks: 0 });
  }
  const mid = [...streets.near(end)].filter((s) => last.was.includes(s.name)).map((s) => closest(s, end)).sort((a, b) => dist(a, end) - dist(b, end))[0] ?? end;
  const side = (go[0] * (door[1] - mid[1]) - go[1] * (door[0] - mid[0])) / (Math.hypot(...go) || 1);
  // The last corner before it, or the one just turned at.
  const corner = last.name ? passing(last, streets).at(-1) : null;
  const by = corner ? corner.names.sort((a, b) => /^[EW] \d/.test(b) - /^[EW] \d/.test(a) || a.length - b.length)[0] : runs.at(-2)?.name || null;
  return { cues, by, side: Math.abs(side) < 8 ? null : side > 0 ? "left" : "right", metres: lengthOf(line) };
}

// ---------- the route, and the page ----------
const unescape = (s) => s.replace(/&(apos|quot|lt|gt|amp);/g, (_, e) => ({ apos: "'", quot: '"', lt: "<", gt: ">", amp: "&" })[e]);
const escape = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
export function readRoute(gpx) {
  const text = (s, tag) => unescape(s.match(new RegExp(`<${tag}>([^<]*)</${tag}>`))?.[1] ?? "");
  const where = (s) => project(+/lat="([^"]+)"/.exec(s)[1], +/lon="([^"]+)"/.exec(s)[1]);
  const stops = [...gpx.matchAll(/<wpt [\s\S]*?<\/wpt>/g)].map(([w]) => ({
    name: text(w, "name"), address: text(w, "mctrot:address"), at: where(w), arrive: Date.parse(text(w, "mctrot:arrive")), depart: Date.parse(text(w, "mctrot:depart")),
  }));
  const track = [...gpx.matchAll(/<trkpt [^>]*>/g)].map(([p]) => where(p));
  // Cut at each stop: the nearest the track comes to it, after the last one.
  const cuts = [];
  let from = 0;
  stops.forEach((stop, k) => {
    let best = null;
    let run = 0;
    const crow = k ? dist(stops[k - 1].at, stop.at) : 0;
    for (let i = from; i < track.length - 1; i++) {
      const [a, b] = [i === from && k ? cuts.at(-1).at : track[i], track[i + 1]];
      const p = closest({ a, b }, stop.at);
      const d = dist(p, stop.at);
      const m = run + dist(a, p);
      if (m > crow * 2.5 + 300) break; // that far on is a later visit to the same street
      if (!best || d < best.d - 0.5) best = { i, at: p, d, m };
      run += dist(a, b);
    }
    cuts.push(best);
    from = best.i;
  });
  const legs = cuts.slice(1).map((c, k) => [cuts[k].at, ...track.slice(cuts[k].i + 1, c.i + 1), c.at]);
  return { stops, legs, offs: cuts.map((c) => c.d) };
}

const clock = (ms) => new Date(ms).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
const far = (m) => (m < 160 ? `${Math.round((m * 3.28084) / 50) * 50 || 50} ft` : `${(m / 1609.34).toFixed(m < 1609 ? 2 : 1).replace(/^0/, "")} mi`);
export function sentence(cue) {
  const street = cue.name || "the footpath";
  const long = cue.blocks ? `${cue.blocks} block${cue.blocks > 1 ? "s" : ""}` : far(cue.metres);
  const head = cue.turn === "Start" ? `${cue.way[0].toUpperCase()}${cue.way.slice(1)} on` : cue.turn === "Turn back" ? "Turn back on" : `${cue.turn} ${cue.turn === "Left" || cue.turn === "Right" || cue.turn === "Continue" ? "on" : "onto"}`;
  return { head, street, long };
}
// One size, one weight, one colour. What's what is only where it is: a way's
// directions, then the McDonald's they go to (with a box to tick), then a gap.
function page(stops, legs) {
  const day = new Date(stops[0].arrive).toLocaleDateString("en-US", { timeZone: "America/New_York", weekday: "long", month: "long", day: "numeric", year: "numeric" });
  const total = legs.reduce((m, l) => m + l.metres, 0);
  const row = (left, right) => `<span>${left}</span><span class="end">${right}</span>`;
  const rows = stops.map((s, i) => {
    const leg = legs[i - 1];
    const cues = (leg?.cues ?? []).map((c) => { const t = sentence(c); return `<p>${row(`${t.head} ${escape(t.street)}`, t.long)}</p>`; });
    const where = [escape(s.address), leg?.by && `near ${escape(leg.by)}`, leg?.side && `on your ${leg.side}`].filter(Boolean).join(", ");
    return `<section>
${cues.map((c) => `${c}\n`).join("")}<label><input type="checkbox">${row(`${i + 1}. ${escape(s.name)}`, clock(s.arrive))}</label>
<p><span>${where}</span></p>
</section>`;
  });
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>McTrot cue sheet, ${day}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; font: inherit; }
  html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
  body { max-width: 30em; margin: 0 auto; padding: 1em; background: #fff; color: #000; font: 18px/1.35 "Helvetica Neue", Helvetica, Arial, sans-serif; font-variant-numeric: tabular-nums; }
  header, section { padding-left: 1.6em; }
  section { margin-top: 2.7em; break-inside: avoid; }
  p, label { display: flex; justify-content: space-between; gap: 0.8em; }
  header p { display: block; }
  label { position: relative; cursor: pointer; }
  input { position: absolute; left: -1.6em; top: 0.175em; width: 1em; height: 1em; appearance: none; -webkit-appearance: none; border: 1px solid #000; border-radius: 0; background: #fff; }
  input:checked { background: #000; }
  section:has(:checked) { opacity: 0.4; }
  .end { flex: none; text-align: right; }
  @media print {
    @page { size: letter portrait; margin: 0.35in; }
    body { max-width: none; padding: 0; columns: 4; column-gap: 0.2in; font-size: 7.5pt; line-height: 1.2; }
    section { margin-top: 1.2em; }
    section:has(:checked) { opacity: 1; }
    input { top: 0.1em; border-width: 0.5pt; }
  }
</style>
<header>
<h1>McTrot cue sheet</h1>
<p>${day}</p>
<p>${stops.length} McDonald’s, ${far(total)}</p>
<p>${clock(stops[0].arrive)} to ${clock(stops.at(-1).arrive)}, planned arrivals</p>
</header>
${rows.join("\n")}
<script>
  // Remember what's ticked, on this device.
  const boxes = [...document.querySelectorAll("input")];
  const key = "cue-sheet ${stops[0].arrive}";
  try {
    const done = JSON.parse(localStorage.getItem(key) ?? "[]");
    boxes.forEach((b, i) => (b.checked = done.includes(i)));
    addEventListener("change", () => localStorage.setItem(key, JSON.stringify(boxes.flatMap((b, i) => (b.checked ? [i] : [])))));
  } catch {}
</script>
</html>
`;
}

export const loadStreets = () => streetMap(JSON.parse(readFileSync(root("data/street-centerline.geojson"), "utf8")).features);
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [from = root("recorder/route-plan.gpx"), out = root("output/cue-sheet.html")] = process.argv.slice(2);
  const { stops, legs, offs } = readRoute(readFileSync(from, "utf8"));
  const streets = loadStreets();
  const all = legs.map((line, i) => directions(line, stops[i + 1].at, streets));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, page(stops, all));
  if (process.env.CUES_SHOWN)
    all.forEach((l, i) => console.log(`${stops[i].name} → ${stops[i + 1].name} (${stops[i + 1].address}), near ${l.by}, ${l.side}, ${far(l.metres)}, ${offs[i + 1].toFixed(0)} m off\n${l.cues.map((c) => { const t = sentence(c); return `    ${t.head} ${t.street}, ${t.long} (${Math.round(c.metres)} m, ${c.way})`; }).join("\n")}`));
  console.log(`${out}: ${stops.length} stops, ${all.reduce((n, l) => n + l.cues.length, 0)} cues`);
}
