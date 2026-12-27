// The city, the storefronts, the trotter, the sky and the weather, as three.js
// objects. Nothing here touches the page, so the tests can run it.
import * as THREE from "three";
import { SunLight } from "three/addons/lights/SunLight.js";
import { sky } from "./baked/sky.js";
import { timetable, walkerAt, wallIndex } from "./walk.js";

const RED = 0xda291c;
const YELLOW = 0xffd100; // the site's yellow
const RAD = Math.PI / 180;

// ---------- looks to tune ----------
export const LOOK = {
  wall: 0.42, // how light the buildings are, 0 to 1
  road: 0.2,
  sidewalk: 0.38,
  trotter: 0.75,
  fog: 0.0017, // clear air; rain and snow add to it
  skyLight: 1, // light from overhead
  sideLight: 0.9, // light from low in the sky, on every side
  // Before dawn the sky is the same all round and corners would vanish, so
  // the sides are lit unevenly on purpose.
  sides: { 90: 1.25, 180: 0.95, 0: 0.65, 270: 0.45 },
  sun: 1.1, // direct sunlight, at its strongest
  shade: 0.4, // how much the sides dim when the sun is out: deeper shadows
  floor: 0.012, // light that's there even at night
  storeLight: 32, // glow on the pavement outside a McDonald's
  halo: 0.4,
  skyline: 0.82, // the most the haze ever hides of a far-off tower on a clear day
};
// m/s: a walk below the first, a full run above the second. A jog is part
// way, for its shorter, quicker steps.
const JOG_FROM = [2, 3.6];
export const CAMERA = { back: 4.2, up: 2.35, shoulder: 0.65, lookAhead: 3.5, lookUp: 1.75, fov: 58, turn: 1.5 };

// Through the trotter's own eyes. eyes: how far up the body they are; bob: m.
export const FIRST_PERSON = { eyes: 0.93, ahead: 0.12, bob: 0.018, fov: 72, turn: 3 };

export const gray = (v) => new THREE.Color().setRGB(v, v, v);

export function geometry(positions, colors) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  if (colors) g.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  g.computeVertexNormals();
  return g;
}

// A building: walls only (nobody sees a roof from the street), darker toward
// the street, each very slightly its own gray. rings: lists of [x, n].
export function wallColumns(b, i, [ox, on], pos, col) {
  const tone = 0.93 + 0.14 * ((Math.sin(i * 12.9898) * 43758.5453) % 1 + 1) % 0.14;
  const mid = Math.min(b.ground + 28, b.ground + (b.top - b.ground) * 0.6);
  const bands = [[b.ground - 3, 0.5], [mid, 0.88], [b.top, 1]]; // from below ground, so slopes leave no gap
  for (const r of b.rings)
    for (let k = 0; k < r.length; k++) {
      const q = r[(k + 1) % r.length];
      const [ax, an, bx, bn] = [r[k][0] - ox, r[k][1] - on, q[0] - ox, q[1] - on];
      for (let j = 0; j < 2; j++) {
        const [[y0, c0], [y1, c1]] = [bands[j], bands[j + 1]];
        pos.push(ax, y0, -an, bx, y0, -bn, bx, y1, -bn, ax, y0, -an, bx, y1, -bn, ax, y1, -an);
        for (const c of [c0, c0, c1, c0, c1, c1]) col.push(c * tone, c * tone, c * tone);
      }
    }
}
const pairs = (flat) => Array.from({ length: flat.length / 2 }, (_, i) => [flat[2 * i], flat[2 * i + 1]]);

function buildCity(slice) {
  const city = new THREE.Group();
  const pos = [];
  const col = [];
  slice.buildings.forEach((b, i) => wallColumns({ ...b, rings: b.rings.map(pairs) }, i, [0, 0], pos, col));
  const walls = new THREE.Mesh(geometry(pos, col), new THREE.MeshLambertMaterial({ color: gray(LOOK.wall), vertexColors: true }));
  walls.name = "buildings";
  walls.castShadow = true;
  city.add(walls);

  const { x, n, cell, cols, rows, heights } = slice.terrain;
  const land = [];
  const at = (c, r) => [x + c * cell, heights[r * cols + c], -(n + r * cell)];
  for (let r = 0; r + 1 < rows; r++)
    for (let c = 0; c + 1 < cols; c++)
      land.push(...at(c, r), ...at(c + 1, r), ...at(c, r + 1), ...at(c + 1, r), ...at(c + 1, r + 1), ...at(c, r + 1));
  city.add(new THREE.Mesh(geometry(land), new THREE.MeshLambertMaterial({ color: gray(LOOK.road) })));

  const tops = [];
  for (let i = 0; i < slice.walkTops.length; i += 3) tops.push(slice.walkTops[i], slice.walkTops[i + 2], -slice.walkTops[i + 1]);
  const curbs = [];
  for (let i = 0; i < slice.curbs.length; i += 6) {
    const [ax, an, ah, bx, bn, bh] = slice.curbs.slice(i, i + 6);
    const [a0, a1, b0, b1] = [ah - 0.05, ah + slice.curb, bh - 0.05, bh + slice.curb];
    curbs.push(ax, a0, -an, bx, b0, -bn, bx, b1, -bn, ax, a0, -an, bx, b1, -bn, ax, a1, -an);
  }
  const paving = new THREE.MeshLambertMaterial({ color: gray(LOOK.sidewalk) });
  city.add(new THREE.Mesh(geometry(tops), paving));
  city.add(new THREE.Mesh(geometry(curbs), new THREE.MeshLambertMaterial({ color: gray(LOOK.sidewalk * 0.8), side: THREE.DoubleSide })));
  for (const mesh of city.children) mesh.receiveShadow = true;
  return city;
}

// A soft round glow, fading to nothing at the edge.
function haloTexture() {
  const N = 64;
  const data = new Uint8Array(N * N * 4);
  for (let i = 0; i < N * N; i++) {
    const d = Math.hypot((i % N) - 31.5, Math.floor(i / N) - 31.5) / 32;
    data.set([255, 255, 255, Math.round(255 * Math.max(0, 1 - d) ** 2.5)], i * 4);
  }
  const t = new THREE.DataTexture(data, N, N);
  t.needsUpdate = true;
  return t;
}

// stops: { at, h, normal, width }. Only the nearest two really light the street:
// lights are dear, and nobody can see one from the next.
export function buildStores(stops) {
  const all = new THREE.Group();
  const halo = haloTexture();
  for (const stop of stops) {
    const g = new THREE.Group();
    const [nx, nn] = stop.normal;
    // Inside this group, +z is out into the street and x runs along the wall.
    g.position.set(stop.at[0], stop.h, -stop.at[1]);
    g.rotation.y = Math.atan2(nx, -nn);
    const w = stop.width;
    const box = (sx, sy, sz, x, y, z, color) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), new THREE.MeshBasicMaterial({ color }));
      m.position.set(x, y, z);
      g.add(m);
      return m;
    };
    box(w, 2.9, 0.1, 0, 1.45, 0.02, YELLOW).name = "window";
    const mullions = Math.max(2, Math.round(w / 1.8));
    for (let i = 0; i <= mullions; i++) box(0.07, 2.9, 0.06, -w / 2 + (i * w) / mullions, 1.45, 0.09, 0x3a0c08);
    box(w, 0.95, 0.35, 0, 3.4, 0.15, RED);
    // The sign that sticks out over the sidewalk, seen from down the block.
    const x = w / 2 - 0.3;
    box(0.16, 1.7, 1.5, x, 5.1, 1.1, RED);
    box(0.2, 0.5, 1.54, x, 5.1, 1.1, YELLOW); // a plain band, no logo
    for (const [color, size, y, z, strength] of [[YELLOW, 11, 2, 0.8, 1], [RED, 8, 4.9, 1.1, 0.9]]) {
      const s = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: halo, color, blending: THREE.AdditiveBlending, depthWrite: false, opacity: LOOK.halo * strength }),
      );
      s.position.set(y > 4 ? x : 0, y, z);
      s.scale.setScalar(size);
      g.add(s);
    }
    all.add(g);
  }
  const lamps = stops.slice(0, 2).map(() => {
    const lamp = new THREE.Group();
    const glow = new THREE.PointLight(YELLOW, LOOK.storeLight, 32, 2);
    const redGlow = new THREE.PointLight(RED, LOOK.storeLight * 0.2, 6, 2); // kept close, or it turns the yellow orange
    lamp.add(glow, redGlow);
    all.add(lamp);
    return lamp;
  });
  all.userData.update = (px, pn) => {
    const away = ({ at }) => Math.hypot(at[0] - px, at[1] - pn);
    const nearest = stops.map((s) => [away(s), s]).sort((a, b) => a[0] - b[0]);
    lamps.forEach((lamp, i) => {
      const stop = nearest[i][1];
      lamp.position.set(stop.at[0], stop.h, -stop.at[1]);
      lamp.rotation.y = Math.atan2(stop.normal[0], -stop.normal[1]);
      lamp.children[0].position.set(0, 2.2, 2);
      lamp.children[1].position.set(stop.width / 2 - 0.3, 4.9, 2.6);
    });
  };
  all.userData.update(0, 0);
  return all;
}

// The trotter: trotter.glb (made by trotter.mjs), in gray. The step follows
// the distance walked, so the feet don't slide whatever the pace.
export const BUILD = { height: 1.8, weight: 75 }; // m and kg: the model as it comes
function buildTrotter({ scene: body, animations }) {
  const { height, cycles } = body.userData;
  const mixer = new THREE.AnimationMixer(body);
  const gaits = ["walk", "jog"].map((name) => {
    const clip = animations.find((a) => a.name === name);
    return { action: mixer.clipAction(clip).play(), duration: clip.duration, cycle: cycles[name] / height };
  });
  const [walk, jog] = gaits;
  jog.action.setEffectiveWeight(0);
  mixer.update(0);
  const fat = [];
  body.traverse((o) => {
    if (!o.isMesh) return;
    o.material = new THREE.MeshLambertMaterial({ color: gray(LOOK.trotter), flatShading: true });
    o.castShadow = o.receiveShadow = true;
    o.frustumCulled = false; // its bounds are those of the pose it was made in
    fat.push(fatten(o, height));
  });
  const trotter = new THREE.Group();
  trotter.add(body);
  // Unseen, the trotter still has a shadow.
  trotter.userData.setSeen = (seen) =>
    body.traverse((o) => {
      if (o.isMesh) o.material.colorWrite = o.material.depthWrite = seen;
    });
  // Up and down with each step, -1 to 1.
  trotter.userData.bob = () => Math.cos(4 * Math.PI * phase);

  const build = { ...BUILD };
  trotter.userData.build = build;
  // Weight goes with volume: a taller trotter of the same shape weighs more,
  // and the rest is made up by filling out or thinning down.
  trotter.userData.setBuild = (changes) => {
    Object.assign(build, changes);
    body.scale.setScalar(build.height / height);
    const sameShape = BUILD.weight * (build.height / BUILD.height) ** 3;
    for (const set of fat) set(build.weight / sameShape);
  };
  trotter.userData.setBuild({});

  // The clips let the feet dip a little under the ground, jogging most of all:
  // lift the body by however far the lowest of the soles is under.
  const soles = [];
  body.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    const { skinIndex, skinWeight } = o.geometry.attributes;
    for (let k = 0; k < skinIndex.count; k++) {
      let foot = 0;
      for (let c = 0; c < 4; c++) if (/(Foot|Toe)/.test(o.skeleton.bones[skinIndex.getComponent(k, c)].name)) foot += skinWeight.getComponent(k, c);
      if (foot > 0.5) soles.push([o, k]);
    }
  });
  const sole = new THREE.Vector3();
  function plant() {
    body.position.y = 0;
    trotter.updateMatrixWorld(true);
    let low = 0;
    for (const [mesh, k] of soles) low = Math.min(low, mesh.getVertexPosition(k, sole).applyMatrix4(mesh.matrixWorld).y - trotter.position.y);
    body.position.y = -low;
  }

  let phase = 0;
  let last = 0;
  // jogging: 0 is a walk, 1 a run, and between the two a bit of both, in step.
  trotter.userData.pose = (stride, jogging = 0) => {
    phase += (stride - last) / (build.height * (walk.cycle + (jog.cycle - walk.cycle) * jogging));
    phase -= Math.floor(phase);
    last = stride;
    walk.action.setEffectiveWeight(1 - jogging);
    jog.action.setEffectiveWeight(jogging);
    for (const { action, duration } of gaits) action.time = phase * duration;
    mixer.update(0);
    plant();
  };
  return trotter;
}

// Where weight goes, by the bone the skin hangs on: 1 is the most.
const FAT = [
  [/^(Hips|Spine|Spine1)$/, 1],
  [/^Spine2$/, 0.75],
  [/UpLeg$/, 0.6],
  [/(Shoulder|Arm)$/, 0.4], // forearms too
  [/(Leg|Neck)$/, 0.3],
  [/^Head$/, 0.15],
];
const FAT_DEPTH = 0.06; // m of padding at the belly for one unit of the morph
const FAT_RANGE = [-0.8, 5]; // thinner than this and limbs turn inside out

// Gives the mesh a morph that pushes the skin out along its normals. Returns
// a function that sets it to give so many times the original volume.
function fatten(mesh, modelHeight) {
  const g = mesh.geometry;
  const { position, skinIndex, skinWeight } = g.attributes;
  if (!g.attributes.normal) g.computeVertexNormals();
  const { normal } = g.attributes;
  const share = mesh.skeleton.bones.map((b) => FAT.find(([name]) => name.test(b.name.replace(/^mixamorig:?/, "")))?.[1] ?? 0);

  // The mesh's own units: compare its triangles' edges with the posed ones.
  mesh.updateWorldMatrix(true, true);
  mesh.skeleton.update();
  const [a, b, p, q] = [0, 0, 0, 0].map(() => new THREE.Vector3());
  let raw = 0;
  let posed = 0;
  for (let k = 0; k < g.index.count; k += 3) {
    const [m, n] = [g.index.getX(k), g.index.getX(k + 1)];
    raw += a.fromBufferAttribute(position, m).distanceTo(b.fromBufferAttribute(position, n));
    posed += mesh.getVertexPosition(m, p).applyMatrix4(mesh.matrixWorld).distanceTo(mesh.getVertexPosition(n, q).applyMatrix4(mesh.matrixWorld));
  }
  const depth = (FAT_DEPTH / BUILD.height) * modelHeight * (raw / posed);

  const push = new Float32Array(position.count * 3);
  for (let v = 0; v < position.count; v++) {
    let amount = 0;
    for (let c = 0; c < 4; c++) amount += share[skinIndex.getComponent(v, c)] * skinWeight.getComponent(v, c);
    a.fromBufferAttribute(normal, v).multiplyScalar(amount * depth).toArray(push, v * 3);
  }
  g.morphAttributes.position = [new THREE.BufferAttribute(push, 3)];
  g.morphTargetsRelative = true;
  mesh.updateMorphTargets();

  const at = (into, v, t) => into.set(position.getX(v) + t * push[v * 3], position.getY(v) + t * push[v * 3 + 1], position.getZ(v) + t * push[v * 3 + 2]);
  const volume = (t) => {
    let sum = 0;
    for (let k = 0; k < g.index.count; k += 3) {
      at(a, g.index.getX(k), t);
      at(b, g.index.getX(k + 1), t);
      at(p, g.index.getX(k + 2), t);
      sum += a.dot(q.crossVectors(b, p)) / 6;
    }
    return sum;
  };
  const original = volume(0);
  return (times) => {
    let [lo, hi] = FAT_RANGE;
    for (let k = 0; k < 24; k++) {
      const mid = (lo + hi) / 2;
      if (volume(mid) / original < times) lo = mid;
      else hi = mid;
    }
    mesh.morphTargetInfluences[0] = (lo + hi) / 2;
    return volume(mesh.morphTargetInfluences[0]) / original;
  };
}

// The sky: a dome coloured by the recorder's simulation, for the simulated
// minute and weather. A few directions are worked out per frame, so it
// never holds a frame up.
const DOME_AZ = 32;
const DOME_EL = [-12, 1, 4, 9, 16, 28, 45, 90];
function buildDome() {
  const pos = [];
  const index = [];
  DOME_EL.forEach((el, r) => {
    for (let a = 0; a <= DOME_AZ; a++) {
      const az = (a / DOME_AZ) * 360 * RAD;
      const R = 3000;
      pos.push(R * Math.cos(el * RAD) * Math.sin(az), R * Math.sin(el * RAD), -R * Math.cos(el * RAD) * Math.cos(az));
      if (r + 1 < DOME_EL.length && a < DOME_AZ) {
        const i = r * (DOME_AZ + 1) + a;
        index.push(i, i + 1, i + DOME_AZ + 1, i + 1, i + DOME_AZ + 2, i + DOME_AZ + 1);
      }
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(new Float32Array(pos.length), 3));
  g.setIndex(index);
  const dome = new THREE.Mesh(
    g,
    new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, fog: false, depthWrite: false }),
  );
  dome.renderOrder = -1;
  dome.frustumCulled = false;
  return dome;
}

export const WEATHER = {
  // sun: the share of direct sunlight that gets through
  clear: { cloudCoverPct: 10, lowPct: 0, visibilityFt: 80_000, fog: 0, sun: 1 },
  cloudy: { cloudCoverPct: 85, lowPct: 50, visibilityFt: 50_000, fog: 0.0003, sun: 0.08 },
  rain: { cloudCoverPct: 100, lowPct: 90, visibilityFt: 20_000, fog: 0.0016, sun: 0 },
  snow: { cloudCoverPct: 100, lowPct: 80, visibilityFt: 9_000, fog: 0.0036, sun: 0 },
};

// The sun, with shadows in two levels: a sharp one near the camera, for the
// trotter and the street, and a coarse one beyond, for the towers.
const SHADOWS = { size: 2048, sharpTo: 45, far: 600 }; // px, m, m
function buildSun() {
  const sun = new SunLight(0xffffff, 0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(SHADOWS.size, SHADOWS.size);
  sun.shadow.camera.far = SHADOWS.far;
  sun.shadow.normalBias = 0.02;
  // SunLightShadow puts the levels' border a quarter of the way out, too far
  // for a person's shadow to be sharp, and has no setting for it: pin it.
  Object.defineProperty(sun.shadow._cascadeSplits, 1, { get: () => SHADOWS.sharpTo, set() {} });
  return sun;
}

// Rain is short lines, snow is dots: a box of them that travels with the
// camera and wraps round, so a few thousand look endless.
const BOX = { x: 26, y: 14, z: 26 };
function buildFall(kind) {
  const N = kind === "rain" ? 2600 : 3200;
  const seeds = Float32Array.from({ length: N * 4 }, () => Math.random());
  const per = kind === "rain" ? 2 : 1;
  const g = new THREE.BufferGeometry();
  const pos = new Float32Array(N * per * 3);
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  const look = { color: 0xffffff, transparent: true, depthWrite: false };
  const fall =
    kind === "rain"
      ? new THREE.LineSegments(g, new THREE.LineBasicMaterial({ ...look, opacity: 0.16 }))
      : new THREE.Points(g, new THREE.PointsMaterial({ ...look, opacity: 0.7, size: 0.05 }));
  fall.frustumCulled = false;
  const wrap = (v, size, centre) => centre - size / 2 + ((((v - centre) / size) % 1) + 1.5) % 1 * size;
  fall.userData.update = (seconds, eye) => {
    const speed = kind === "rain" ? 8.5 : 1.1;
    const wind = kind === "rain" ? 1.3 : 0.5;
    for (let i = 0; i < N; i++) {
      const [a, b, c, d] = [seeds[i * 4], seeds[i * 4 + 1], seeds[i * 4 + 2], seeds[i * 4 + 3]];
      const v = speed * (0.8 + 0.4 * d);
      const sway = kind === "snow" ? 0.35 * Math.sin(seconds * (0.6 + d) + a * 40) : 0;
      const x = wrap(a * BOX.x + wind * seconds + sway, BOX.x, eye.x);
      const y = wrap(b * BOX.y - v * seconds, BOX.y, eye.y + 2);
      const z = wrap(c * BOX.z + 0.4 * wind * seconds, BOX.z, eye.z);
      pos.set([x, y, z], i * per * 3);
      if (per === 2) pos.set([x - wind * 0.045, y + v * 0.045, z - wind * 0.018], i * 6 + 3);
    }
    g.attributes.position.needsUpdate = true;
  };
  return fall;
}

// The baked stretch of the Jan 2 route, for createWorld.
export function stretch(slice) {
  const table = timetable(slice);
  const group = buildCity(slice);
  const stores = buildStores(slice.stops.map((stop) => {
    const doorway = slice.path.reduce((a, p) => (Math.abs(p[3] - stop.s) < Math.abs(a[3] - stop.s) ? p : a));
    return { ...stop, h: doorway[2] };
  }));
  group.add(stores);
  return {
    origin: slice.origin,
    walk: { ...table, stops: slice.stops, at: (ms) => walkerAt(slice, table, ms) },
    city: { group, clearTo: wallIndex(slice), color: group.getObjectByName("buildings").material.color, update: stores.userData.update },
  };
}

// later: how much further on the sky is than the walk, in ms, to try other light.
// model: trotter.glb, as GLTFLoader loads it. A world takes it over.
// place: { origin, turn, walk, city }, from stretch() here or onIsland() in
// island.js. turn: which way its "north" is, in degrees clockwise from north.
export function createWorld(place, model, { weather = "clear", later = 0 } = {}) {
  const { walk: table, city, turn = 0 } = place;
  const { clearTo } = city;
  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x000000, LOOK.fog);
  const camera = new THREE.PerspectiveCamera(CAMERA.fov, 1, 0.1, 6000);

  const trotter = buildTrotter(model);
  const dome = buildDome();
  const overhead = new THREE.HemisphereLight(0xffffff, 0x000000, 1);
  const floor = new THREE.AmbientLight(0xffffff, LOOK.floor * Math.PI);
  const sides = [90, 0, 270, 180].map((azimuth) => {
    const light = new THREE.DirectionalLight(0xffffff, 1);
    light.position.set(Math.sin((azimuth - turn) * RAD) * 10, 4, -Math.cos((azimuth - turn) * RAD) * 10);
    light.userData.azimuth = azimuth;
    return light;
  });
  const sun = buildSun();
  dome.rotation.y = turn * RAD;
  scene.add(sun, dome, city.group, trotter, overhead, floor, ...sides);

  // ---------- sky ----------
  const colors = dome.geometry.attributes.color;
  const now = new Float32Array(colors.array.length);
  const c = new THREE.Color();
  let job = null;
  let skyFor = null;
  let hurry = false; // the time or weather was just changed by hand
  const domeColor = (el, azimuth, into) => {
    const a = Math.round((((azimuth % 360) + 360) % 360) / (360 / DOME_AZ));
    const i = (DOME_EL.indexOf(el) * (DOME_AZ + 1) + a) * 3;
    return into.setRGB(colors.array[i], colors.array[i + 1], colors.array[i + 2]);
  };
  function skyStep(walkMs, budget) {
    const ms = walkMs + later;
    const key = `${weather}:${Math.round(ms / 20_000)}`;
    if (!job && key !== skyFor) {
      const { lat, lon } = place.origin;
      job = { key, i: 0, sky: sky(ms, lat, lon, WEATHER[weather]) };
    }
    if (!job) {
      hurry = false;
      return;
    }
    const total = DOME_EL.length * DOME_AZ;
    for (let k = 0; k < budget && job.i < total; k++, job.i++) {
      const r = Math.floor(job.i / DOME_AZ);
      const a = job.i % DOME_AZ;
      // The top is one point; below the horizon is the horizon again.
      if (DOME_EL[r] === 90 && a > 0) now.copyWithin((r * (DOME_AZ + 1) + a) * 3, r * (DOME_AZ + 1) * 3, r * (DOME_AZ + 1) * 3 + 3);
      else c.set(job.sky.color(Math.max(1, DOME_EL[r]), (a / DOME_AZ) * 360)).toArray(now, (r * (DOME_AZ + 1) + a) * 3);
      if (a === 0) now.copyWithin((r * (DOME_AZ + 1) + DOME_AZ) * 3, r * (DOME_AZ + 1) * 3, r * (DOME_AZ + 1) * 3 + 3);
    }
    if (job.i < total) return;
    colors.array.set(now);
    colors.needsUpdate = true;
    skyFor = job.key;
    const { elevation, azimuth } = job.sky.sun;
    const direct = job.sky.sunlight();
    job = null;
    // Low sun comes through more air: dimmer and redder.
    const strength = direct ? Math.min(1, (0.2126 * direct[0] + 0.7152 * direct[1] + 0.0722 * direct[2]) / 0.6) ** 0.7 * WEATHER[weather].sun : 0;
    sun.intensity = LOOK.sun * Math.PI * strength;
    if (strength > 0) {
      const most = Math.max(...direct);
      sun.color.setRGB(direct[0] / most, direct[1] / most, direct[2] / most);
      const level = Math.cos(elevation * RAD);
      sun.position.set(level * Math.sin((azimuth - turn) * RAD), Math.sin(elevation * RAD), -level * Math.cos((azimuth - turn) * RAD));
    }
    domeColor(90, 0, overhead.color);
    overhead.groundColor.copy(overhead.color).multiplyScalar(0.25);
    overhead.intensity = LOOK.skyLight * Math.PI;
    for (const light of sides) {
      domeColor(9, light.userData.azimuth, light.color);
      light.intensity = LOOK.sideLight * Math.PI * LOOK.sides[light.userData.azimuth] * (1 - LOOK.shade * strength);
    }
  }

  // ---------- weather ----------
  let fall = null;
  function setWeather(kind) {
    weather = kind;
    hurry = true;
    if (fall) {
      scene.remove(fall);
      fall.geometry.dispose();
      fall.material.dispose();
    }
    fall = kind === "rain" || kind === "snow" ? buildFall(kind) : null;
    if (fall) scene.add(fall);
    scene.fog.density = LOOK.fog + WEATHER[kind].fog;
    city.setClear?.(WEATHER[kind].fog < 0.001);
  }

  // ---------- gait ----------
  // The trotter jogs when crossing the screen too fast to walk, whatever the
  // reason: Jog is on, or the walk is being played fast.
  let jogging = 0;
  let strode = null;
  function gait(w, seconds) {
    const step = strode === null ? 0 : w.stride - strode;
    strode = w.stride;
    if (!(seconds > 0) || step <= 0) return jogging; // paused, or indoors: as before
    const pace = step / seconds;
    const wanted = w.stop ? 0 : THREE.MathUtils.clamp((pace - JOG_FROM[0]) / (JOG_FROM[1] - JOG_FROM[0]), 0, 1);
    jogging += (wanted - jogging) * (1 - Math.exp(-6 * seconds));
    return jogging;
  }

  // ---------- camera ----------
  const look = { yaw: 0, pitch: 0, idle: 99 }; // dragged away from straight behind
  let heading = null;
  let view = 0; // the way the camera looks, clockwise from north
  let reach = 1; // how much of the way back the camera is: walls push it in
  let firstPerson = false;
  let held = null; // outside a McDonald's: where the camera waits, and how it's let go
  let fresh = true; // nothing to wait from: just started, or jumped
  const eye = new THREE.Vector3();
  const target = new THREE.Vector3();
  const swing = (from, to, f) => from + Math.atan2(Math.sin(to - from), Math.cos(to - from)) * f;

  function moveCamera(w, seconds) {
    // While the trotter is inside, look toward the next McDonald's.
    const next = w.stop && table.stops.find((v) => v.s > w.s && v.arrive > w.stop.arrive);
    const facing = next ? Math.atan2(next.at[0] - w.stop.door[0], next.at[1] - w.stop.door[1])
      : w.stop && heading !== null ? heading
      : Math.atan2(w.dir[0], w.dir[1]);
    if (heading === null) heading = facing;
    heading = swing(heading, facing, 1 - Math.exp(-(firstPerson ? FIRST_PERSON : CAMERA).turn * seconds));
    look.idle += seconds;
    if (look.idle > 3) {
      const f = 1 - Math.exp(-1.2 * seconds);
      look.yaw = swing(look.yaw, 0, f);
      look.pitch -= look.pitch * f;
    }
    const a = (view = heading + look.yaw);
    const [fx, fn] = [Math.sin(a), Math.cos(a)]; // forward
    // Follow the pavement outside, not the trotter through the wall.
    const [mx, mn] = w.stop ? w.stop.door : [w.x, w.n];
    const tall = trotter.userData.build.height / BUILD.height;
    if (firstPerson) {
      const up = trotter.userData.build.height * FIRST_PERSON.eyes + trotter.userData.bob() * FIRST_PERSON.bob * tall * (1 + jogging);
      eye.set(mx + fx * FIRST_PERSON.ahead, (w.level ?? w.h) + up, -(mn + fn * FIRST_PERSON.ahead));
      const level = Math.cos(look.pitch);
      target.set(eye.x + fx * level, eye.y - Math.sin(look.pitch), eye.z - fn * level);
    } else if (w.stop && !fresh) wait(fx, fn, seconds);
    else {
      followFrom(w, mx, mn, fx, fn, tall, seconds);
      if (held) letGo(mx, mn, seconds);
    }
    fresh = false;
    camera.position.copy(eye);
    camera.lookAt(target);
    dome.position.set(eye.x, eye.y, eye.z);
    // Things fade into the sky behind them, near enough: the horizon ahead.
    domeColor(4, (a / Math.PI) * 180 + turn, c);
    scene.fog.color.lerp(c, seconds > 0 ? 1 - Math.exp(-3 * seconds) : 1);
  }

  // The trotter is inside: stay put, and only turn.
  function wait(fx, fn, seconds) {
    if (!held || held.gone) {
      const level = Math.hypot(target.x - eye.x, target.z - eye.z);
      held = { eye: eye.clone(), target: new THREE.Vector3(), level, down: eye.y - target.y, pitch: look.pitch, aside: null, for: 0, gone: 0, off: null };
      // It was looking a little across the trotter's shoulder: ease that out too.
      held.aside = (target.x - eye.x) * fn + (target.z - eye.z) * fx;
    }
    held.for += seconds;
    const aside = held.aside * Math.exp(-2 * held.for);
    const down = held.down + (Math.sin(look.pitch) - Math.sin(held.pitch)) * held.level;
    eye.copy(held.eye);
    target.set(eye.x + fx * held.level + fn * aside, eye.y - down, eye.z - fn * held.level + fx * aside);
    held.target.copy(target);
  }

  // The trotter is out again: drift from there to the usual place behind, in a
  // second or two, or a few metres if the walk is played fast.
  function letGo(mx, mn, seconds) {
    const off = Math.hypot(mx - held.eye.x, mn + held.eye.z);
    held.off ??= off;
    held.gone = Math.max(held.gone + seconds / 1.8, (off - held.off) / 6);
    if (held.gone >= 1) return void (held = null);
    const k = 1 - THREE.MathUtils.smoothstep(held.gone, 0, 1);
    eye.lerp(held.eye, k);
    target.lerp(held.target, k);
    const free = clearTo(mx, mn, eye.x, -eye.z);
    if (free < 1) {
      const room = Math.max(0.05, free - 0.1);
      eye.x = mx + (eye.x - mx) * room;
      eye.z = -mn + (eye.z + mn) * room;
    }
  }

  // Third person: behind the trotter, over one shoulder, clear of the walls.
  function followFrom(w, mx, mn, fx, fn, tall, seconds) {
    const [rx, rn] = [fn, -fx]; // right
    const level = w.level ?? w.h; // the ground, with the curbs evened out
    const back = CAMERA.back * Math.cos(look.pitch);
    const cx = mx - fx * back + rx * CAMERA.shoulder;
    const cn = mn - fn * back + rn * CAMERA.shoulder;
    const length = Math.hypot(cx - mx, cn - mn);
    const free = clearTo(mx, mn, cx, cn);
    const room = free >= 1 ? 1 : Math.max(0.05, free - 0.35 / length);
    // In at once, out gently.
    reach = room < reach ? room : reach + (room - reach) * (1 - Math.exp(-2 * seconds));
    eye.set(mx + (cx - mx) * reach, level + CAMERA.up * tall + CAMERA.back * Math.sin(look.pitch), -(mn + (cn - mn) * reach));
    target.set(mx + fx * CAMERA.lookAhead, level + CAMERA.lookUp * tall - CAMERA.lookAhead * Math.sin(look.pitch) * 0.9, -(mn + fn * CAMERA.lookAhead));
  }

  setWeather(weather);

  return {
    scene,
    camera,
    table,
    trotter,
    clearTo,
    setWeather,
    get later() {
      return later;
    },
    set later(ms) {
      later = ms;
      hurry = true;
    },
    sun,
    get firstPerson() {
      return firstPerson;
    },
    set firstPerson(on) {
      firstPerson = on;
      trotter.userData.setSeen(!on);
      camera.fov = (on ? FIRST_PERSON : CAMERA).fov;
      camera.updateProjectionMatrix();
      Object.assign(look, { yaw: 0, pitch: 0 });
      heading = null; // cut, don't swoop
      held = null;
      fresh = true;
      reach = 1;
    },
    get jogging() {
      return jogging;
    },
    // { height, weight }, in m and kg; either on its own is fine
    get build() {
      return { ...trotter.userData.build };
    },
    set build(changes) {
      trotter.userData.setBuild(changes);
    },
    // "#rrggbb"
    get buildingColor() {
      return `#${city.color.getHexString()}`;
    },
    set buildingColor(hex) {
      city.color.set(hex);
    },
    get view() {
      return view;
    },
    get weather() {
      return weather;
    },
    drag(dx, dy) {
      look.yaw += dx;
      // Your own eyes can look right up at the towers.
      const [lo, hi] = firstPerson ? [-1.45, 1.2] : [-0.35, 0.9];
      look.pitch = Math.max(lo, Math.min(hi, look.pitch + dy));
      look.idle = 0;
    },
    // Start again somewhere else in the walk, with no swooping there.
    jump(ms) {
      heading = null;
      held = null;
      fresh = true;
      strode = null;
      reach = 1;
      job = null;
      skyStep(ms, Infinity);
    },
    update(ms, seconds, elapsed) {
      const w = table.at(ms);
      city.update?.(w.x, w.n);
      trotter.visible = w.visible;
      trotter.position.set(w.x, w.h, -w.n);
      const face = Math.atan2(w.dir[0], -w.dir[1]);
      trotter.rotation.y = seconds > 0 ? swing(trotter.rotation.y, face, 1 - Math.exp(-8 * seconds)) : face;
      trotter.userData.pose(w.stride, gait(w, seconds));
      moveCamera(w, seconds);
      skyStep(ms, hurry ? 64 : 6);
      fall?.userData.update(elapsed, eye);
      return w;
    },
  };
}
