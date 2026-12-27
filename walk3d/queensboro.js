// The Queensboro Bridge's roadways, over First Avenue and the river, on piers:
// not its towers or trusses. queensboro.mjs bakes their outlines.
import * as THREE from "three";
import { geometry, gray } from "./scene.js";

const SHADE = 0.3; // how light, 0 to 1
const THICK = 1.4; // m, a deck

// How high each deck is, [x, m], from the city's heights along it. The
// lower one is hidden from the air past the start: 8 m under the upper.
const UPPER = [[1700, 19], [1730, 21], [1760, 26], [1797, 29], [1858, 33], [1919, 37], [1979, 39], [2062, 45], [2183, 48], [2427, 51], [2670, 51], [2799, 50], [2921, 48], [3042, 43], [3164, 39], [3286, 35], [3408, 31], [3529, 27]];
const DECKS = {
  upper: UPPER,
  lower: [[1660, 21], [1717, 23], [1778, 25], [1839, 27], [1925, 29], ...UPPER.filter(([x]) => x > 1960).map(([x, h]) => [x, h - 8])],
  outer: [[1700, 19], [1762, 21], [1822, 24], [1883, 27], [1944, 31], [2005, 33], [2065, 36], [2126, 38], [2248, 41], [2492, 45], [2674, 44], [2795, 44], [2940, 42], [3062, 37], [3204, 31], [3323, 27], [3441, 23], [3529, 21]],
};
const between = (list, x) => {
  const i = Math.max(1, Math.min(list.length - 1, list.findIndex(([a]) => a >= x) < 0 ? list.length : list.findIndex(([a]) => a >= x)));
  const [[a, p], [b, q]] = [list[i - 1], list[i]];
  return p + (q - p) * Math.max(0, Math.min(1, (x - a) / (b - a)));
};
export const deckHeight = (deck, x) => between(DECKS[deck], x);

// The sides of the upper deck.
const side = (x) => [-2782.3, -2798.6].map((y) => y - (x - 2100) * 0.0145);
// Small piers, clear of First Avenue, then big ones: the ends of the real
// bridge's steel, and where its towers stand, from its spans of 143, 360, 192,
// 300 and 140 m.
const PIERS = [1786, 1811, 1836, 1890, 1916, 1942];
const BIG_PIERS = [1973, 2116, 2476, 2668, 2968, 3108];

// A straight post from a to b, [x, y, height] each.
function beam(out, a, b, wide, deep = wide) {
  const from = new THREE.Vector3(a[0], a[2], -a[1]);
  const to = new THREE.Vector3(b[0], b[2], -b[1]);
  const along = to.clone().sub(from).normalize();
  const s = new THREE.Vector3().crossVectors(along, Math.abs(along.y) > 0.99 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).normalize();
  const t = new THREE.Vector3().crossVectors(s, along);
  const corners = [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([p, q]) => s.clone().multiplyScalar((p * wide) / 2).addScaledVector(t, (q * deep) / 2));
  for (let i = 0; i < 4; i++) {
    const [p, q] = [corners[i], corners[(i + 1) % 4]];
    const [w, x, y, z] = [from.clone().add(p), from.clone().add(q), to.clone().add(q), to.clone().add(p)];
    for (const v of [w, x, y, w, y, z]) out.push(v.x, v.y, v.z);
  }
}

function clip(poly, inside) {
  return poly.flatMap((a, i) => {
    const b = poly[(i + 1) % poly.length];
    const [da, db] = [inside(a), inside(b)];
    const t = da / (da - db);
    return [...(da >= 0 ? [a] : []), ...(da >= 0 !== db >= 0 ? [[a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]] : [])];
  });
}

function buildDeck(out, name, polygon, ground) {
  const STEP = 24; // m, to follow the slope
  const v = polygon.map((r) => r.map((p) => new THREE.Vector2(...p)));
  if (THREE.ShapeUtils.area(v[0]) < 0) v[0].reverse();
  for (const h of v.slice(1)) if (THREE.ShapeUtils.area(h) > 0) h.reverse();
  const flat = v.flat();
  const top = (x, y) => Math.max(deckHeight(name, x), ground(x, y) + 0.05);
  // Low down it's a ramp with solid sides; higher up it's open underneath.
  const under = (x, y) => (top(x, y) - ground(x, y) < 5 ? ground(x, y) - 1 : top(x, y) - THICK);
  for (const t of THREE.ShapeUtils.triangulateShape(v[0], v.slice(1))) {
    const tri = t.map((i) => [flat[i].x, flat[i].y]);
    const xs = tri.map((p) => p[0]);
    for (let x = Math.floor(Math.min(...xs) / STEP) * STEP; x < Math.max(...xs); x += STEP) {
      const part = clip(clip(tri, (p) => p[0] - x), (p) => x + STEP - p[0]);
      for (let k = 1; k + 1 < part.length; k++) {
        const face = [part[0], part[k], part[k + 1]];
        for (const [a, b] of face) out.push(a, top(a, b), -b);
        for (const [a, b] of face.reverse()) out.push(a, under(a, b), -b);
      }
    }
  }
  for (const ring of v)
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length];
      const parts = Math.max(1, Math.ceil(Math.abs(b.x - a.x) / STEP));
      for (let j = 0; j < parts; j++) {
        const [p, q] = [a.clone().lerp(b, j / parts), a.clone().lerp(b, (j + 1) / parts)];
        const [w, x, y, z] = [[p, under], [q, under], [q, top], [p, top]].map(([at, h]) => [at.x, h(at.x, at.y) + (h === top ? 0.9 : 0), -at.y]); // a parapet
        out.push(...w, ...x, ...y, ...w, ...y, ...z);
      }
    });
}

// data: baked/queensboro.json. ground: (x, n) => m. Gives a mesh.
export function buildBridge({ decks }, ground) {
  const road = [];
  for (const [name, list] of Object.entries(decks)) for (const polygon of list) buildDeck(road, name, polygon, ground);
  const post = (x, y, top, wide) => beam(road, [x, y, ground(x, y) - 5], [x, y, top], wide);
  for (const x of PIERS) {
    const [n, s] = side(x);
    for (const y of [n + 1, (n + s) / 2, s - 1]) post(x, y, deckHeight("lower", x) - THICK, 1.6);
  }
  for (const x of BIG_PIERS) {
    const [n, s] = side(x);
    for (const y of [n, s]) post(x, y, deckHeight("lower", x) - 1, 5);
  }

  const m = new THREE.Mesh(geometry(road), new THREE.MeshLambertMaterial({ color: gray(SHADE), side: THREE.DoubleSide }));
  m.name = "bridge";
  m.castShadow = m.receiveShadow = true;
  return m;
}

// Over the river, south of it, looking up at it.
export const RIVER = { x: 2310, n: -3040, h: 16, yaw: 0, pitch: -0.13, near: [2160, -2880] };

// From a helicopter, going round the river end of it. Nothing within 70 m of
// the circle is over 131 m tall.
const FLIGHT = { x: 2290, n: -2795, round: 450, up: 230, lap: 100 }; // m, m, m, m, s
// still: hover, for anyone who'd rather things didn't move.
export function helicopter(still = false) {
  let from = null;
  return (seconds) => {
    from ??= seconds;
    const t = still ? 0 : seconds - from;
    const a = 2.6 + (t / FLIGHT.lap) * 2 * Math.PI; // clockwise from north; it starts over the river, south-east
    const h = FLIGHT.up + (still ? 0 : 2 * Math.sin(t * 0.7) + 1.2 * Math.sin(t * 1.13)); // never quite level
    return {
      x: FLIGHT.x + FLIGHT.round * Math.sin(a), n: FLIGHT.n + FLIGHT.round * Math.cos(a), h,
      yaw: a + Math.PI, pitch: Math.atan((h - 55) / FLIGHT.round), near: [2160, -2800], aloft: true,
    };
  };
}

// Where to look at it from: on the way there, about 65 m short.
export const BRIDGE = [1850, -2790];
export function wayThere(walk) {
  let best = null;
  walk.path.forEach(([x, n], i) => {
    const d = Math.hypot(x - BRIDGE[0], n - BRIDGE[1]);
    if (!best || d < best.d) best = { d, i };
  });
  if (best.d > 150) return null; // this walk doesn't pass it
  let i = best.i;
  while (i > 0 && walk.path[best.i][3] - walk.path[i][3] < 65) i--;
  const s = walk.path[i][3];
  let [a, b] = [walk.start, walk.end];
  while (b - a > 100) walk.at((a + b) / 2).s < s ? (a = (a + b) / 2) : (b = (a + b) / 2);
  return b;
}
