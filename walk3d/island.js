// The whole island, as three.js objects, from what island.mjs bakes. Tiles
// load around the trotter; buildings are made a few at a time as they come
// into reach, and only those that can be seen from the trotter's tile are drawn.
import * as THREE from "three";
import { createHeights } from "./heights.js";
import { buildStores, geometry, gray, LOOK, roofs, wallColumns } from "./scene.js";
import { trackWalk, wallGrid } from "./walk.js";

const LOAD = 2; // tiles each way to load around the trotter's own
const PAVED = 480; // m: past this the sidewalks can't be told from the road
const LAND = { cells: 48, within: 2600 }; // a piece of ground, and how far off to draw it
const ALOFT = { reach: 1800, load: 4, paved: 1000 }; // m, tiles, m: what's made and drawn from the air
const WATER = -0.6; // m: the rivers' level
const KEEP = 2200; // m: buildings farther off than this are forgotten
const BUDGET = 4; // ms a frame to spend making things
const SHEET = 2; // px per metre, for the minimap

// Undoes island.mjs's steps: centimetres from point to point, to [x, y] in metres.
function points(steps, from = 0, to = steps.length, at = [0, 0]) {
  const out = [];
  for (let i = from; i < to; i += 2) {
    at[0] += steps[i];
    at[1] += steps[i + 1];
    out.push([at[0] / 100, at[1] / 100]);
  }
  return out;
}

// city: city.json. loadTile: (key) => a promise of that tile's JSON. sea: where
// the water is, { texture, shore, west, north, wide, high }, from streets.mjs.
export function createIsland(city, loadTile, sea) {
  const { tile: TILE } = city;
  const terrain = { ...city.terrain, heights: Int32Array.from(city.terrain.heights) };
  for (let i = 0; i < terrain.heights.length; i++) if (i % terrain.cols) terrain.heights[i] += terrain.heights[i - 1];
  const ground = createHeights(terrain);
  const keyAt = (x, n) => `${Math.floor(x / TILE)}_${Math.floor(n / TILE)}`;
  const corner = (key) => key.split("_").map((v) => v * TILE);
  const exists = new Set(city.tiles);
  const group = new THREE.Group();
  const walls = wallGrid();

  // ---------- buildings ----------
  const color = gray(LOOK.wall);
  const wallsOf = (haze) => {
    const m = new THREE.MeshLambertMaterial({ vertexColors: true });
    m.color = color; // one colour between them
    if (haze)
      m.onBeforeCompile = (shader) => {
        shader.uniforms.haze = haze;
        shader.fragmentShader = `uniform float haze;\n${shader.fragmentShader}`.replace(
          "#include <fog_fragment>",
          THREE.ShaderChunk.fog_fragment.replace("gl_FragColor.rgb = mix", "fogFactor = min( fogFactor, haze );\n\tgl_FragColor.rgb = mix"),
        );
      };
    return m;
  };
  const near = wallsOf();
  const buildings = city.buildings.map(([base, height, ...rings], id) => {
    const r = rings.map((s) => points(s));
    return { id, ground: base / 100, height, top: (base + height) / 100, rings: r, home: keyAt(...r[0][0]) };
  });
  const homes = new Map(); // tile: the buildings that stand there, towers aside
  const towers = [];
  for (const b of buildings) {
    if (b.height >= city.tower) towers.push(b);
    else if (homes.has(b.home)) homes.get(b.home).push(b);
    else homes.set(b.home, [b]);
  }
  // Towers are always there, and never quite lost in the haze on a clear day.
  const skylineHaze = { value: LOOK.skyline };
  const skyline = (() => {
    const [pos, col] = [[], []];
    for (const b of towers) wallColumns(b, b.id, [0, 0], pos, col), walls.add(b.rings);
    const m = new THREE.Mesh(geometry(pos, col), wallsOf(skylineHaze));
    m.name = "skyline";
    m.castShadow = true;
    return m;
  })();
  group.add(skyline);

  const blocks = new Map(); // tile: { mesh, spans }, a mesh of every building there
  const walled = new Set();
  function makeBlock(key) {
    const o = corner(key);
    const [pos, col] = [[], []];
    const spans = new Map();
    for (const b of homes.get(key)) {
      const from = pos.length / 3;
      wallColumns(b, b.id, o, pos, col);
      spans.set(b.id, [from, pos.length / 3 - from]);
      if (!walled.has(key)) walls.add(b.rings);
    }
    walled.add(key);
    const mesh = new THREE.Mesh(geometry(pos, col), near);
    mesh.position.set(o[0], 0, -o[1]);
    mesh.castShadow = true;
    mesh.name = "buildings";
    group.add(mesh);
    const block = { mesh, spans };
    blocks.set(key, block);
    pick(block);
  }
  // Draw only what can be seen from the trotter's tile.
  let seen = new Set();
  function pick({ mesh, spans }) {
    const some = [...spans].filter(([id]) => seen.has(id)).map(([, span]) => span);
    mesh.visible = some.length > 0 && !aloft;
    if (!some.length) return;
    const index = new Uint32Array(some.reduce((a, s) => a + s[1], 0));
    let i = 0;
    for (const [from, count] of some) for (let k = 0; k < count; k++) index[i++] = from + k;
    mesh.geometry.index?.array && mesh.geometry.dispose();
    mesh.geometry.setIndex(new THREE.BufferAttribute(index, 1));
  }

  // From the air: every building about, roofs and all, whatever the street
  // can see. Made the first time, for the place it's first wanted.
  let aloft = null;
  let above = null;
  function setAloft(at) {
    if (Boolean(at) === Boolean(aloft)) return;
    aloft = at;
    if (at && !above) {
      above = new THREE.Group();
      above.name = "from above";
      const [walls, tops] = [[[], []], [[], []]];
      for (const b of buildings) {
        const [x, n] = b.rings[0][0];
        if (Math.hypot(x - at[0], n - at[1]) > ALOFT.reach) continue;
        if (b.height < city.tower) wallColumns(b, b.id, at, ...walls);
        roofs(b, at, ...tops);
      }
      for (const [name, [pos, col]] of [["buildings", walls], ["roofs", tops]]) {
        const m = new THREE.Mesh(geometry(pos, col), near);
        m.position.set(at[0], 0, -at[1]);
        m.castShadow = m.receiveShadow = true;
        m.name = name;
        above.add(m);
      }
      group.add(above);
    }
    if (above) above.visible = Boolean(at);
    blocks.forEach(pick);
  }

  // ---------- the ground ----------
  const roadway = new THREE.MeshLambertMaterial({ color: gray(LOOK.road) });
  // The ground stops at the shore: whatever of it is over water isn't drawn.
  const ashore = (material, where = "<") => {
    if (!sea) return material;
    material.customProgramCacheKey = () => `shore ${where}`; // or three.js takes the two for the same
    material.onBeforeCompile = (shader) => {
      shader.uniforms.sea = { value: sea.texture };
      shader.uniforms.seaBox = { value: new THREE.Vector4(sea.west, sea.north, sea.wide, sea.high) };
      shader.vertexShader = `varying vec2 vSpot;\n${shader.vertexShader}`.replace(
        "#include <project_vertex>", "#include <project_vertex>\n\tvSpot = ( modelMatrix * vec4( transformed, 1.0 ) ).xz;");
      shader.fragmentShader = `varying vec2 vSpot;\nuniform sampler2D sea;\nuniform vec4 seaBox;\n${shader.fragmentShader}`.replace(
        "#include <map_fragment>",
        `if ( texture2D( sea, vec2( ( vSpot.x - seaBox.x ) / seaBox.z, 1.0 - ( seaBox.y + vSpot.y ) / seaBox.w ) ).r ${where} 0.5 ) discard;`);
    };
    return material;
  };
  ashore(roadway);
  // And the water isn't drawn where there's land: some, in the cuts down to
  // the tunnels, is lower than the river.
  // The water, level all over, and the sides of the land down to it.
  const stone = new THREE.MeshLambertMaterial({ color: gray(LOOK.road * 1.3), side: THREE.DoubleSide });
  function makeSeawall() {
    const pos = [];
    for (const line of sea.shore)
      for (let i = 0; i + 1 < line.length; i++) {
        const [p, q] = [line[i], line[i + 1]];
        const parts = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / 10));
        for (let j = 0; j < parts; j++) {
          const [a, b] = [j / parts, (j + 1) / parts].map((t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
          const [ha, hb] = [ground(...a), ground(...b)];
          pos.push(a[0], WATER - 1, -a[1], b[0], WATER - 1, -b[1], b[0], hb, -b[1], a[0], WATER - 1, -a[1], b[0], hb, -b[1], a[0], ha, -a[1]);
        }
      }
    const seawall = new THREE.Mesh(geometry(pos), stone);
    seawall.receiveShadow = true;
    seawall.name = "seawall";
    group.add(seawall);
  }
  if (sea) {
    const water = new THREE.Mesh(new THREE.PlaneGeometry(40_000, 50_000).rotateX(-Math.PI / 2), ashore(new THREE.MeshLambertMaterial({ color: gray(LOOK.water) }), ">="));
    water.position.y = WATER;
    water.receiveShadow = true;
    water.name = "water";
    group.add(water);
    makeSeawall();
  }
  const lands = new Map();
  function makeLand(key) {
    const [c0, r0] = key.split("_").map((v) => v * LAND.cells);
    const { x, y, cell, cols, rows, heights } = terrain;
    const w = Math.min(LAND.cells, cols - 1 - c0) + 1;
    const d = Math.min(LAND.cells, rows - 1 - r0) + 1;
    const h = (c, r) => heights[Math.max(0, Math.min(rows - 1, r)) * cols + Math.max(0, Math.min(cols - 1, c))] / 100;
    const pos = new Float32Array(w * d * 3);
    const normal = new Float32Array(w * d * 3);
    const index = [];
    const up = new THREE.Vector3();
    for (let r = 0; r < d; r++)
      for (let c = 0; c < w; c++) {
        const i = r * w + c;
        const [cc, rr] = [c0 + c, r0 + r];
        pos.set([c * cell, h(cc, rr), -r * cell], i * 3);
        up.set(h(cc - 1, rr) - h(cc + 1, rr), 2 * cell, h(cc, rr + 1) - h(cc, rr - 1)).normalize().toArray(normal, i * 3);
        if (r + 1 < d && c + 1 < w) index.push(i, i + 1, i + w, i + 1, i + w + 1, i + w);
      }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("normal", new THREE.BufferAttribute(normal, 3));
    g.setIndex(index);
    const mesh = new THREE.Mesh(g, roadway);
    mesh.position.set(x + c0 * cell, 0, -(y + r0 * cell));
    mesh.receiveShadow = true;
    mesh.name = "ground";
    group.add(mesh);
    lands.set(key, mesh);
  }

  // ---------- tiles ----------
  const paving = ashore(new THREE.MeshLambertMaterial({ color: gray(LOOK.sidewalk) }));
  const curbing = ashore(new THREE.MeshLambertMaterial({ color: gray(LOOK.sidewalk * 0.8), side: THREE.DoubleSide }));
  const curb = city.curb / 100;
  const tiles = new Map(); // key: { see, roads, meshes }, or "coming"
  function makeTile(key, { see, walk, curb: edges, road }) {
    const o = corner(key);
    const height = (p) => ground(o[0] + p[0], o[1] + p[1]);
    const tops = [];
    const paved = new Map(); // terrain cell: its pieces of sidewalk
    for (const [counts, steps] of walk) {
      const at = [0, 0];
      let i = 0;
      for (const n of counts) {
        const flat = points(steps, i, (i += 2 * n), at);
        const cell = cellAt(flat.reduce((a, p) => a + p[0], 0) / n, flat.reduce((a, p) => a + p[1], 0) / n);
        if (paved.has(cell)) paved.get(cell).push(flat);
        else paved.set(cell, [flat]);
        const piece = flat.map((p) => [p[0], height(p) + curb, -p[1]]);
        for (let k = 1; k + 1 < n; k++) tops.push(...piece[0], ...piece[k], ...piece[k + 1]);
      }
    }
    const sides = [];
    for (const [counts, steps] of edges) {
      const at = [0, 0];
      let i = 0;
      for (const n of counts) {
        const line = points(steps, i, (i += 2 * n), at);
        for (let k = 0; k + 1 < n; k++) {
          const [p, q] = [line[k], line[k + 1]];
          const parts = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / 5));
          for (let j = 0; j < parts; j++) {
            const [a, b] = [j / parts, (j + 1) / parts].map((t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
            const [ha, hb] = [height(a), height(b)];
            const [a0, a1, b0, b1] = [
              [a[0], ha - 0.05, -a[1]], [a[0], ha + curb, -a[1]],
              [b[0], hb - 0.05, -b[1]], [b[0], hb + curb, -b[1]],
            ];
            sides.push(...a0, ...b0, ...b1, ...a0, ...b1, ...a1);
          }
        }
      }
    }
    const meshes = [[tops, paving], [sides, curbing]].filter(([pos]) => pos.length).map(([pos, material]) => {
      const m = new THREE.Mesh(geometry(pos), material);
      m.position.set(o[0], 0, -o[1]);
      m.receiveShadow = true;
      m.name = "sidewalk";
      group.add(m);
      return m;
    });
    let last = 0;
    return { paved, see: see.map((d) => (last += d)), roads: road.map((rings) => rings.map((r) => points(r))), meshes };
  }

  // Whether there's sidewalk there: 1 or 0, or null if the tile isn't here yet.
  const cellAt = (x, n) => Math.floor(x / terrain.cell) * 1000 + Math.floor(n / terrain.cell);
  function pavedAt(x, n) {
    const key = keyAt(x, n);
    const { paved } = tiles.get(key) ?? {};
    if (!paved) return null;
    const o = corner(key);
    const [px, pn] = [x - o[0], n - o[1]];
    for (const p of paved.get(cellAt(px, pn)) ?? []) {
      let odd = false;
      for (let i = 0, j = p.length - 1; i < p.length; j = i++)
        if (p[i][1] > pn !== p[j][1] > pn && px < p[i][0] + ((pn - p[i][1]) / (p[j][1] - p[i][1])) * (p[j][0] - p[i][0])) odd = !odd;
      if (odd) return 1;
    }
    return 0;
  }
  // The trotter's footing: up onto a curb just before it, and down just after,
  // so the feet are never in it. level is the same more gently, for the camera.
  function stand(w) {
    if (w.stop) {
      w.h = w.level = ground(...w.stop.door) + curb;
      return w;
    }
    const along = [-2, -1.5, -1, -0.5, -0.25, 0, 0.25, 0.5, 1, 1.5, 2].map((d) => pavedAt(w.x + w.dir[0] * d, w.n + w.dir[1] * d));
    if (along.includes(null)) return w;
    const mean = (a, b) => along.slice(a, b).reduce((s, v) => s + v, 0) / (b - a);
    const here = ground(w.x, w.n);
    w.h = here + curb * Math.max(mean(3, 6), mean(5, 8), along[5]);
    w.level = here + curb * mean(0, 11);
    return w;
  }

  const stores = city.stores.map((s) => ({
    ...s, map: s.map.map((v) => v / 100), at: s.at.map((v) => v / 100), door: s.door.map((v) => v / 100), width: s.width / 100,
  }));
  const shops = buildStores(stores.map((s) => ({ ...s, h: ground(...s.door) + curb })));
  group.add(shops);

  // ---------- keeping up with the trotter ----------
  let here = null; // the tile whose view is drawn
  const ready = []; // tiles that have come but aren't made yet
  const distance = (key, size, x, n, [ox, on] = [0, 0]) => {
    const [c, r] = key.split("_").map(Number);
    return Math.hypot(ox + (c + 0.5) * size - x, on + (r + 0.5) * size - n);
  };
  const around = (x, n, reach) => {
    const [c, r] = [Math.floor(x / TILE), Math.floor(n / TILE)];
    const keys = [];
    for (let i = -reach; i <= reach; i++) for (let j = -reach; j <= reach; j++) keys.push(`${c + i}_${r + j}`);
    return keys.filter((k) => exists.has(k));
  };
  function forget(tile) {
    for (const m of tile.meshes) group.remove(m), m.geometry.dispose();
  }
  function update(x, n, budget = BUDGET) {
    const stop = performance.now() + budget;
    const load = aloft ? ALOFT.load : LOAD;
    for (const key of around(x, n, load)) {
      if (tiles.has(key)) continue;
      tiles.set(key, "coming");
      loadTile(key).then((data) => ready.push([key, data]), () => setTimeout(() => tiles.delete(key), 3000)); // try again soon
    }
    ready.sort((a, b) => distance(b[0], TILE, x, n) - distance(a[0], TILE, x, n));
    while (ready.length && performance.now() < stop) {
      const [key, data] = ready.pop();
      tiles.set(key, makeTile(key, data));
    }
    const at = keyAt(x, n);
    if (at !== here && tiles.get(at)?.see) {
      here = at;
      seen = new Set(tiles.get(at).see);
      blocks.forEach(pick);
      for (const [key, t] of tiles)
        if (t.meshes && distance(key, TILE, x, n) > (load + 2) * TILE * 1.5) forget(t), tiles.delete(key);
      for (const [key, b] of blocks)
        if (distance(key, TILE, x, n) > KEEP) group.remove(b.mesh), b.mesh.geometry.dispose(), blocks.delete(key);
    }
    for (const t of tiles.values())
      if (t.meshes) for (const m of t.meshes) m.visible = Math.hypot(m.position.x + TILE / 2 - x, -m.position.z + TILE / 2 - n) < (aloft ? ALOFT.paved : PAVED);
    // The ground, then this tile's buildings, then the ones next door will need.
    const size = LAND.cells * terrain.cell;
    const from = [terrain.x, terrain.y];
    for (let c = 0; c * LAND.cells < terrain.cols - 1; c++)
      for (let r = 0; r * LAND.cells < terrain.rows - 1; r++) {
        const key = `${c}_${r}`;
        const close = distance(key, size, x, n, from) < LAND.within;
        if (close && !lands.has(key)) makeLand(key);
        else if (!close && lands.has(key)) group.remove(lands.get(key)), lands.get(key).geometry.dispose(), lands.delete(key);
      }
    for (const reach of [0, 1]) {
      const wanted = new Set();
      for (const key of around(x, n, reach)) for (const id of tiles.get(key)?.see ?? []) if (!blocks.has(buildings[id].home)) wanted.add(buildings[id].home);
      for (const key of [...wanted].sort((a, b) => distance(a, TILE, x, n) - distance(b, TILE, x, n))) {
        if (performance.now() > stop) return false;
        if (distance(key, TILE, x, n) < KEEP) makeBlock(key);
      }
    }
    shops.userData.update(x, n);
    return !ready.length && around(x, n, load).every((k) => tiles.get(k) !== "coming");
  }

  // ---------- the minimap's streets ----------
  const sheets = new Map();
  function sheet(key, color) {
    if (sheets.has(key)) return sheets.get(key);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = TILE * SHEET;
    const g = canvas.getContext("2d");
    g.setTransform(SHEET, 0, 0, -SHEET, 0, TILE * SHEET);
    g.fillStyle = color;
    for (const rings of tiles.get(key).roads) {
      g.beginPath();
      for (const r of rings) {
        for (const p of r) g.lineTo(...p);
        g.closePath();
      }
      g.fill("evenodd");
    }
    sheets.set(key, canvas);
    if (sheets.size > 80) sheets.delete(sheets.keys().next().value);
    return canvas;
  }
  // Onto a canvas in metres, right and down from the trotter, north up.
  const paintStreets = (g, { x, n }, color) => {
    for (const key of around(x, n, LOAD)) {
      if (!tiles.get(key)?.roads) continue;
      const o = corner(key);
      g.drawImage(sheet(key, color), o[0] - x, n - o[1] - TILE, TILE + 0.3, TILE + 0.3);
    }
  };

  return {
    group, ground, pavedAt, stand, stores, update, setAloft, paintStreets, clearTo: walls.clearTo, color,
    setClear: (clear) => (skylineHaze.value = clear ? LOOK.skyline : 1),
    counts: () => ({ tiles: tiles.size, blocks: blocks.size, seen: seen.size, here }),
  };
}

// A walk through it, for createWorld and createMinimap. walk: as
// walk-track.mjs or planned-walk.mjs writes it, or the same thing made live.
export function onIsland(island, walk) {
  const track = trackWalk(walk, island.stores, (x, n, onCurb) => island.ground(x, n) + (onCurb ? 0.15 : 0));
  return { origin: { lat: 40.77, lon: -73.97 }, turn: 29, walk: { ...track, planned: Boolean(walk.planned), at: (ms) => island.stand(track.at(ms)) }, city: island };
}
