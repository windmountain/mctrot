// The city, the storefronts, the trotter, the sky and the weather, as three.js
// objects. Nothing here touches the page, so the tests can run it.
import * as THREE from "three";
import { SunLight } from "three/addons/lights/SunLight.js";
import { sky } from "./baked/sky.js";

export const YELLOW = 0xffd100; // the site's yellow
const RAD = Math.PI / 180;

// ---------- looks to tune ----------
export const LOOK = {
  wall: 0.674, // how light the buildings are, 0 to 1: #d6d6d6, 84% on a screen
  road: 0.2,
  water: 0.05,
  sidewalk: 0.38,
  trotter: 0.75,
  fog: 0.0017, // the haze there always is: the city is only drawn so far. The weather's adds to it
  skyLight: 1, // light from overhead
  sideLight: 0.9, // light from low in the sky, on every side
  // Before dawn the sky is the same all round and corners would vanish, so
  // the sides are lit unevenly on purpose.
  sides: { 90: 1.25, 180: 0.95, 0: 0.65, 270: 0.45 },
  sun: 1.1, // direct sunlight, at its strongest
  shade: 0.4, // how much the sides dim when the sun is out: deeper shadows
  floor: 0.012, // light that's there even at night
  storeLight: 32, // light on the trotter and the walls outside a McDonald's
  panel: 2.1, // and on the pavement: how many times brighter its window is than it can be drawn
  // Wet pavement: how dark it gets, how much of the sky it shows. Then snow,
  // 0 to 1.
  damp: { road: 0.5, walk: 0.55 },
  shine: 0.75,
  snow: 0.8,
  skyline: 0.82, // the most the haze ever hides of a far-off tower on a clear day
};
// m/s: a walk below the first, a full run above the second. A jog is part
// way, for its shorter, quicker steps.
const JOG_FROM = [2, 3.6];
export const CAMERA = { back: 4.2, up: 2.35, shoulder: 0.65, lookAhead: 3.5, lookUp: 1.75, fov: 58, turn: 1.5 };

// While the trotter is in a McDonald's, the camera walks backward across the
// street, waits, and walks back in time to meet the trotter coming out.
// pace: m/s. ease: s to get going, and to stop. most: m from the door. kerb: m
// onto the far sidewalk. aim: m up the storefront.
export const CROSSING = { pace: 1.45, ease: 1, most: 45, kerb: 1.5, aim: 2.2, turn: 2.5 };

// Where the camera parks to look at a storefront. radians, radians, m, m up.
const PARKED = { round: 0.6, up: 0.02, off: 13, aim: 2.8 };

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
// A McDonald's: a tall window, and a sign that sticks out over the
// sidewalk, all yellow.
const WINDOW = 3.85; // m tall
const SIGN = { side: 1.5, thick: 0.16, up: 5.1, out: 1.1 }; // m
// stops: { at, h, normal, width }. Only the nearest two really light the street:
// lights are dear, and nobody can see one from the next. To the trotter and the
// walls they're bulbs; the pavement, which shows their shape, has userData.panels
// (pavement.js): each one's window, then its sign.
export function buildStores(stops) {
  const all = new THREE.Group();
  const yellow = new THREE.MeshBasicMaterial({ color: YELLOW });
  const square = new THREE.BoxGeometry(SIGN.thick, SIGN.side, SIGN.side);
  for (const stop of stops) {
    const g = new THREE.Group();
    const [nx, nn] = stop.normal;
    // Inside this group, +z is out into the street and x runs along the wall.
    g.position.set(stop.at[0], stop.h, -stop.at[1]);
    g.rotation.y = Math.atan2(nx, -nn);
    const add = (name, shape, material, x, y, z) => {
      const m = new THREE.Mesh(shape, material);
      m.position.set(x, y, z);
      m.name = name;
      g.add(m);
    };
    add("window", new THREE.BoxGeometry(stop.width, WINDOW, 0.1), yellow, 0, WINDOW / 2, 0.02);
    add("sign", square, yellow, stop.width / 2 - 0.3, SIGN.up, SIGN.out);
    all.add(g);
  }
  const lamps = stops.slice(0, 2).map(() => {
    const lamp = new THREE.Group();
    const glow = new THREE.PointLight(YELLOW, LOOK.storeLight, 32, 2);
    const signGlow = new THREE.PointLight(YELLOW, LOOK.storeLight * 0.2, 6, 2);
    lamp.add(glow, signGlow);
    all.add(lamp);
    return lamp;
  });
  const panels = lamps.flatMap(() => [0, 1].map(() => ({ at: new THREE.Vector3(), side: new THREE.Vector3(), out: new THREE.Vector3(), tall: 0 })));
  all.userData.panels = panels;
  all.userData.update = (px, pn) => {
    const away = ({ at }) => Math.hypot(at[0] - px, at[1] - pn);
    const nearest = stops.map((s) => [away(s), s]).sort((a, b) => a[0] - b[0]);
    lamps.forEach((lamp, i) => {
      const stop = nearest[i][1];
      lamp.position.set(stop.at[0], stop.h, -stop.at[1]);
      lamp.rotation.y = Math.atan2(stop.normal[0], -stop.normal[1]);
      lamp.children[0].position.set(0, 2.2, 2);
      lamp.children[1].position.set(stop.width / 2 - 0.3, 4.9, 2.6);
      const out = new THREE.Vector3(stop.normal[0], 0, -stop.normal[1]);
      const along = new THREE.Vector3(out.z, 0, -out.x); // the wall, to the sign's end
      const [window, sign] = [panels[2 * i], panels[2 * i + 1]];
      window.at.copy(lamp.position).addScaledVector(out, 0.07).setY(stop.h + WINDOW / 2);
      window.side.copy(along).multiplyScalar(stop.width / 2);
      window.out.copy(out);
      window.tall = WINDOW / 2;
      sign.at.copy(lamp.position).addScaledVector(along, stop.width / 2 - 0.3).addScaledVector(out, SIGN.out).setY(stop.h + SIGN.up);
      sign.side.copy(out).multiplyScalar(SIGN.side / 2);
      sign.out.copy(along);
      sign.tall = SIGN.side / 2;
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
  // falls: mm an hour of it, as rain or as melted snow
  // ground: mm of water, and of snow as water, lying on the road and the sidewalk
  clear: { cloudCoverPct: 10, lowPct: 0, sun: 1, falls: 0, ground: [0, 0, 0, 0] },
  cloudy: { cloudCoverPct: 85, lowPct: 50, sun: 0.08, falls: 0, ground: [0, 0, 0, 0] },
  rain: { cloudCoverPct: 100, lowPct: 90, sun: 0, falls: 2, ground: [1.1, 0, 1.1, 0] },
  snow: { cloudCoverPct: 100, lowPct: 80, sun: 0, falls: 0.7, ground: [0.2, 2.2, 0.2, 3] },
};

// How far anyone can see, m, when no one's measured it: 15 miles in dry air,
// and less the harder it's falling. Snow hides far more than the same water as rain.
const SEEN = 3.912; // Koschmieder: visibility × what each metre takes out
const DRY_AIR = 24_000;
export function visibilityIn(kind, mmPerHour) {
  const taken = kind === "rain" ? 0.365e-3 * mmPerHour ** 0.63 : kind === "snow" ? 2.6e-3 * mmPerHour ** 0.9 : 0;
  return SEEN / (SEEN / DRY_AIR + taken);
}
// The fog that's 98% thick there.
const fogFor = (metres) => Math.sqrt(SEEN) / metres;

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
// What the rain and snow sliders move. falling: how hard, as times the usual.
// puddles: how high they fill, 0 to 1. shine: times the usual.
// panel: LOOK.panel. Or null, to go
// by the weather: wind, m/s in the street; from, degrees; visibility, m;
// water and snow, mm on the ground.
export const STORM = { falling: 1, puddles: 1, shine: 1, panel: LOOK.panel, wind: null, from: null, visibility: null, water: null, snow: null };
const BREEZE = { wind: 1.3, from: 320 }; // with no real one to go by: from the northwest
const STREET_WIND = 0.5; // of the wind above the roofs
const HARDEST = 3; // times the usual
function buildFall(kind) {
  const usual = kind === "rain" ? 2600 : 3200;
  const N = usual * HARDEST;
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
  const blown = [0, 0]; // m, so far: added up, or a change of wind would throw it all about
  let before = null;
  fall.userData.update = (seconds, eye, falling, blows) => {
    const speed = kind === "rain" ? 8.5 : 1.1;
    const [east, south] = blows.map((v) => (kind === "rain" ? v : v * 0.4)); // flakes are slow, and would be gone
    const passed = Math.max(0, seconds - (before ?? seconds));
    blown[0] += east * passed;
    blown[1] += south * passed;
    before = seconds;
    const count = Math.round(usual * Math.min(HARDEST, falling));
    g.setDrawRange(0, count * per);
    for (let i = 0; i < count; i++) {
      const [a, b, c, d] = [seeds[i * 4], seeds[i * 4 + 1], seeds[i * 4 + 2], seeds[i * 4 + 3]];
      const v = speed * (0.8 + 0.4 * d);
      const sway = kind === "snow" ? 0.35 * Math.sin(seconds * (0.6 + d) + a * 40) : 0;
      const x = wrap(a * BOX.x + blown[0] + sway, BOX.x, eye.x);
      const y = wrap(b * BOX.y - v * seconds, BOX.y, eye.y + 2);
      const z = wrap(c * BOX.z + blown[1], BOX.z, eye.z);
      pos.set([x, y, z], i * per * 3);
      if (per === 2) pos.set([x - east * 0.045, y + v * 0.045, z - south * 0.045], i * 6 + 3);
    }
    g.attributes.position.needsUpdate = true;
  };
  return fall;
}

// later: how much further on the sky is than the walk, in ms, to try other light.
// model: trotter.glb, as GLTFLoader loads it. A world takes it over.
// place: { origin, turn, walk, city }, from onIsland() in island.js.
// turn: which way its "north" is, in degrees clockwise from north.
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
    const key = `${weather}:${Math.round(ms / 20_000)}:${Math.round(4 * Math.log2(visible))}`;
    if (!job && key !== skyFor) {
      const { lat, lon } = place.origin;
      job = { key, i: 0, sky: sky(ms, lat, lon, { ...WEATHER[weather], visibilityFt: visible / 0.3048 }) };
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
  const storm = { ...STORM };
  let windAt = null;
  const wind = { wind: 0, from: 0 }; // as it is now
  function blow(ms) {
    const real = windAt?.(ms);
    wind.wind = storm.wind ?? (real ? real.speed * STREET_WIND : BREEZE.wind);
    wind.from = storm.from ?? real?.from ?? BREEZE.from;
    const a = (wind.from - turn) * RAD;
    return [-Math.sin(a) * wind.wind, Math.cos(a) * wind.wind]; // where it goes, on the scene's x and z
  }
  let visibilityAt = null;
  let visible = DRY_AIR; // m
  function hazeStep(ms, share) {
    const wanted = storm.visibility ?? visibilityAt?.(ms) ?? visibilityIn(weather, WEATHER[weather].falls * storm.falling);
    visible *= (wanted / visible) ** share;
    scene.fog.density = LOOK.fog + fogFor(visible);
    // What's left to see of a tower 3 km off.
    city.setHaze?.(Math.exp((-SEEN * 3000) / visible));
  }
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
  }

  // ---------- wet and white pavement ----------
  // Whatever's asked for comes over a few seconds; a jump is there at once.
  const lying = [0, 0, 0, 0]; // road's water, its snow, the sidewalk's
  let groundAt = null;
  const low = new THREE.Color();
  function groundStep(ms, share) {
    const g = groundAt?.(ms);
    const wanted = g ? [g.road.water, g.road.snow, g.walk.water, g.walk.snow] : [...WEATHER[weather].ground];
    if (storm.water !== null) wanted[0] = wanted[2] = storm.water;
    if (storm.snow !== null) wanted[1] = wanted[3] = storm.snow;
    lying.forEach((v, i) => (lying[i] = v + (wanted[i] - v) * share));
    // Down a street, what a wet one shows is the low sky, mostly; from above, the top of it.
    low.setRGB(0, 0, 0);
    for (const light of sides) low.r += light.color.r / 4, low.g += light.color.g / 4, low.b += light.color.b / 4;
    city.setGround?.(lying, overhead.color, low, storm);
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
  let crossing = null; // outside a McDonald's: the camera's walk across the street and back
  let parked = null; // looking at a storefront: how far round, how far up, how far off
  let held = null; // just after: where that ended, and how it's let go
  let fresh = true; // nothing to wait from: just started, or jumped
  const eye = new THREE.Vector3();
  const target = new THREE.Vector3();
  const swing = (from, to, f) => from + Math.atan2(Math.sin(to - from), Math.cos(to - from)) * f;

  function moveCamera(w, seconds, ms) {
    // First person, inside: look toward the next McDonald's.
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
    let a = (view = heading + look.yaw);
    const [fx, fn] = [Math.sin(a), Math.cos(a)]; // forward
    // Follow the pavement outside, not the trotter through the wall.
    const [mx, mn] = w.stop ? w.stop.door : [w.x, w.n];
    const tall = trotter.userData.build.height / BUILD.height;
    if (firstPerson) {
      const up = trotter.userData.build.height * FIRST_PERSON.eyes + trotter.userData.bob() * FIRST_PERSON.bob * tall * (1 + jogging);
      eye.set(mx + fx * FIRST_PERSON.ahead, (w.level ?? w.h) + up, -(mn + fn * FIRST_PERSON.ahead));
      const level = Math.cos(look.pitch);
      target.set(eye.x + fx * level, eye.y - Math.sin(look.pitch), eye.z - fn * level);
    } else if (w.stop && parked) a = park(w);
    else if (w.stop) a = cross(w, ms, tall);
    else {
      if (crossing) {
        held = { eye: crossing.end.eye, target: crossing.end.target, gone: 0, off: null };
        crossing = null;
      }
      followFrom(w, mx, mn, fx, fn, tall, seconds);
      if (held) letGo(mx, mn, seconds);
    }
    fresh = false;
    view = a;
    camera.position.copy(eye);
    camera.lookAt(target);
    dome.position.set(eye.x, eye.y, eye.z);
    // Things fade into the sky behind them, near enough: the horizon ahead.
    domeColor(4, (a / Math.PI) * 180 + turn, c);
    scene.fog.color.lerp(c, seconds > 0 ? 1 - Math.exp(-3 * seconds) : 1);
  }

  // Outside a McDonald's, to look it over: dragging goes round it.
  function park({ stop, h }) {
    const { at, door, normal: [nx, nn] } = stop;
    const [c, s] = [Math.cos(parked.round), Math.sin(parked.round)];
    const [dx, dn] = [nx * c + nn * s, nn * c - nx * s]; // from the store, toward the camera
    const level = Math.cos(parked.up) * parked.off;
    const free = clearTo(...door, at[0] + dx * level, at[1] + dn * level);
    const room = free >= 1 ? 1 : Math.max(0.1, free - 0.05);
    const [x, n] = [at[0] + dx * level, at[1] + dn * level].map((v, i) => door[i] + (v - door[i]) * room);
    eye.set(x, Math.max(city.ground(x, n) + 0.5, h + PARKED.aim + Math.sin(parked.up) * parked.off), -n);
    target.set(at[0], h + PARKED.aim, -at[1]);
    crossing = held = null;
    return Math.atan2(at[0] - x, at[1] - n);
  }

  // How far across the street to go: just onto the far sidewalk, m from the door.
  function farSide({ door, normal }) {
    const spot = (m) => [door[0] + normal[0] * m, door[1] + normal[1] * m];
    const wall = clearTo(...door, ...spot(60)) * 60;
    const runs = []; // of sidewalk, past the first curb
    let off = false;
    for (let m = 0; m < Math.min(wall, CROSSING.most); m += 0.5) {
      const paved = city.pavedAt?.(...spot(m));
      if (!paved) off = true;
      else if (off && runs.at(-1)?.[1] === m - 0.5) runs.at(-1)[1] = m;
      else if (off) runs.push([m, m]);
    }
    // The one along the buildings, if there is one, and not an island in the road.
    // With none at all, on to the building opposite, or as far as it goes.
    const side = runs.find(([, to]) => to > wall - 2) ?? runs.findLast(([from, to]) => to - from > 2) ?? runs.at(-1);
    return Math.max(3, Math.min(side ? side[0] + CROSSING.kerb : CROSSING.most, wall - 1));
  }

  // From one spot by the storefront to `far` m straight out from the door: points, and
  // how far along each is. It's square to the storefront after the first few metres.
  function wayOut({ door, normal: [nx, nn] }, from, far) {
    const [dx, dn] = [from.x - door[0], -from.z - door[1]];
    const out = dx * nx + dn * nn;
    const aside = dx * nn - dn * nx;
    const points = [];
    for (let i = 0; i <= 80; i++) {
      const m = out + ((far - out) * i) / 80;
      const k = aside * (1 - THREE.MathUtils.smoothstep(m - out, 0, Math.min(9, far - out)));
      const p = [door[0] + nx * m + nn * k, door[1] + nn * m - nx * k];
      const last = points.at(-1);
      points.push([...p, last ? last[2] + Math.hypot(p[0] - last[0], p[1] - last[1]) : 0]);
    }
    return points;
  }
  // m walked after some seconds of a way that long, easing off and to a stop; and how long it takes.
  const { pace, ease } = CROSSING;
  const takes = (long) => (long > pace * ease ? long / pace + ease : 2 * Math.sqrt((long * ease) / pace));
  function walked(long, t) {
    const all = takes(long);
    if (t <= 0) return 0;
    if (t >= all) return long;
    const top = Math.min(ease, all / 2);
    const part = (u) => (pace * u * u) / (2 * ease);
    if (t < top) return part(t);
    if (t > all - top) return long - part(all - t);
    return part(top) + (pace / ease) * top * (t - top);
  }

  function startCrossing(w, tall) {
    const { stop } = w;
    const lasts = (stop.depart - stop.arrive) / 1000;
    const before = { eye: eye.clone(), target: target.clone(), reach, pitch: look.pitch };
    // Where it has to be when the trotter's off again: behind, as usual.
    const dir = stop.away ?? table.at(stop.depart + 2000).dir;
    look.pitch = 0;
    reach = 1;
    followFrom(w, ...stop.door, ...dir, tall, 0);
    const end = { eye: eye.clone(), target: target.clone(), reach, heading: Math.atan2(...dir) };
    look.pitch = before.pitch;
    const start = fresh
      ? { eye: new THREE.Vector3(stop.door[0] + stop.normal[0] * CAMERA.back, end.eye.y, -(stop.door[1] + stop.normal[1] * CAMERA.back)), target: new THREE.Vector3(stop.at[0], w.h + CROSSING.aim, -stop.at[1]) }
      : before;
    let far = farSide(stop);
    let ways;
    const plan = () => (ways = [start, end].map((v) => wayOut(stop, v.eye, far)));
    const needs = () => plan().reduce((sum, v) => sum + takes(v.at(-1)[2]), 0);
    while (needs() > lasts && far > 5) far -= 0.5; // a quick stop: turn round part way
    const hurry = Math.max(1, needs() / lasts); // quicker still: walk faster
    const [out, back] = ways.map((v) => (takes(v.at(-1)[2]) * 1000) / hurry);
    crossing = { stop, far, depart: stop.depart, start, end, hurry, hurryBack: hurry, dragged: fresh ? 0 : look.yaw, out: ways[0], in: ways[1], there: stop.arrive + out, back: Math.max(stop.depart - back, stop.arrive + out) };
  }

  // Live, it can turn out only later when they leave, and which way.
  function replanReturn(w, ms, tall) {
    const { stop } = w;
    const { yaw, pitch } = look;
    const dir = stop.away ?? table.at(stop.depart + 2000).dir;
    look.pitch = 0;
    reach = 1;
    followFrom(w, ...stop.door, ...dir, tall, 0);
    look.pitch = pitch;
    look.yaw = yaw;
    crossing.end = { eye: eye.clone(), target: target.clone(), reach, heading: Math.atan2(...dir) };
    crossing.in = wayOut(stop, eye, crossing.far);
    const from = Math.max(ms, crossing.there);
    const needs = takes(crossing.in.at(-1)[2]);
    crossing.hurryBack = Math.max(1, needs / Math.max(0.5, (stop.depart - from) / 1000));
    crossing.back = Math.max(stop.depart - (needs * 1000) / crossing.hurryBack, from);
    crossing.depart = stop.depart;
  }

  // The trotter is inside. Gives the way the camera looks.
  function cross(w, ms, tall) {
    if (crossing?.stop !== w.stop) startCrossing(w, tall);
    else if (crossing.depart !== w.stop.depart) replanReturn(w, ms, tall);
    held = null;
    const { stop, start, end } = crossing;
    const coming = ms >= crossing.back;
    const way = coming ? crossing.in : crossing.out;
    const long = way.at(-1)[2];
    // Coming back is the way out from where it ends, the other way round.
    const m = walked(long, ((coming ? stop.depart - ms : ms - stop.arrive) / 1000) * (coming ? crossing.hurryBack : crossing.hurry));
    const i = Math.max(1, way.findIndex((p) => p[2] >= m));
    const [p, q] = [way[i - 1], way[i]];
    const u = q[2] > p[2] ? (m - p[2]) / (q[2] - p[2]) : 0;
    const [x, n] = [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u];
    // As high off the ground as when following; the curbs evened out.
    const near = coming ? end : start;
    const rise = (px, pn) => city.ground(px, pn) + CAMERA.up * tall;
    const k = THREE.MathUtils.smoothstep(m, 0, 4);
    eye.set(x, rise(x, n) + (near.eye.y - rise(near.eye.x, -near.eye.z)) * (1 - k) + 0.15 * k, -n);

    // Turn to the storefront going out, and coming back turn the way the trotter will go.
    const angles = (from, to) => [Math.atan2(to.x - from.x, from.z - to.z), Math.atan2(from.y - to.y, Math.hypot(to.x - from.x, to.z - from.z))];
    const shop = angles(eye, new THREE.Vector3(stop.at[0], w.h + CROSSING.aim, -stop.at[1]));
    const other = angles(near.eye, near.target);
    if (!coming) other[0] -= crossing.dragged; // which is added below
    const f = THREE.MathUtils.smoothstep((coming ? stop.depart - ms : ms - stop.arrive) / 1000, 0, CROSSING.turn);
    const yaw = swing(other[0], shop[0], f) + look.yaw;
    const pitch = THREE.MathUtils.clamp(other[1] + (shop[1] - other[1]) * f + look.pitch, -1.2, 1.2);
    target.set(eye.x + Math.sin(yaw) * Math.cos(pitch), eye.y - Math.sin(pitch), eye.z - Math.cos(yaw) * Math.cos(pitch));
    heading = end.heading;
    reach = end.reach;
    return yaw;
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
  groundStep(0, 1);
  hazeStep(0, 1);

  return {
    scene,
    camera,
    table,
    trotter,
    clearTo,
    setWeather,
    // (ms) => { road: { water, snow }, walk: { water, snow } } in mm, or null to
    // go by the weather. A live walk's comes from the recorder.
    set groundAt(f) {
      groundAt = f;
    },
    // (ms) => { speed, from } above the roofs, or null. A live walk's is the real one.
    set windAt(f) {
      windAt = f;
    },
    // (ms) => how far anyone can see, m, or null.
    set visibilityAt(f) {
      visibilityAt = f;
    },
    get visibility() {
      return visible;
    },
    // { wind, from }, in the street, right now
    get wind() {
      return { ...wind };
    },
    // Some or all of STORM.
    get storm() {
      return { ...storm };
    },
    set storm(changes) {
      Object.assign(storm, changes);
      if ("visibility" in changes) hurry = true;
    },
    get lying() {
      return [...lying];
    },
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
      held = crossing = null;
      fresh = true;
      reach = 1;
    },
    // While the camera waits across the street there's nothing to see: until
    // when, in ms, or null if there is.
    idleUntil(ms) {
      if (!crossing || ms < crossing.there || ms >= crossing.back) return null;
      return crossing.back;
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
    // The way the trotter's going, wherever anyone's looking: clockwise from the
    // grid's north, in radians.
    get facing() {
      return Math.PI - trotter.rotation.y;
    },
    get weather() {
      return weather;
    },
    drag(dx, dy) {
      if (parked) {
        parked.round = THREE.MathUtils.clamp(parked.round + dx, -1.3, 1.3);
        parked.up = THREE.MathUtils.clamp(parked.up + dy, -0.15, 1.1);
        return;
      }
      look.yaw += dx;
      // Your own eyes can look right up at the towers.
      const [lo, hi] = firstPerson ? [-1.45, 1.2] : [-0.35, 0.9];
      look.pitch = Math.max(lo, Math.min(hi, look.pitch + dy));
      look.idle = 0;
    },
    // While the trotter's in a McDonald's: park outside it, until the next
    // jump, or stop that.
    set parked(on) {
      parked = on ? { ...PARKED } : null;
      fresh = true;
    },
    get parked() {
      return Boolean(parked);
    },
    // Nearer, or farther, while parked.
    dolly(times) {
      if (parked) parked.off = THREE.MathUtils.clamp(parked.off * times, 4, 45);
    },
    // Start again somewhere else in the walk, with no swooping there.
    jump(ms) {
      parked = null;
      heading = null;
      held = crossing = null;
      fresh = true;
      strode = null;
      reach = 1;
      job = null;
      hazeStep(ms, 1);
      skyStep(ms, Infinity);
      groundStep(ms, 1);
    },
    update(ms, seconds, elapsed) {
      const w = table.at(ms);
      // Across the street, the camera may see what can't be seen from the door.
      city.update?.(...(crossing ? [eye.x, -eye.z] : [w.x, w.n]));
      trotter.visible = w.visible;
      trotter.position.set(w.x, w.h, -w.n);
      const face = Math.atan2(w.dir[0], -w.dir[1]);
      trotter.rotation.y = seconds > 0 ? swing(trotter.rotation.y, face, 1 - Math.exp(-8 * seconds)) : face;
      trotter.userData.pose(w.stride, gait(w, seconds));
      moveCamera(w, seconds, ms);
      skyStep(ms, hurry ? 64 : 6);
      groundStep(ms, 1 - Math.exp(-seconds / 1.5));
      hazeStep(ms, 1 - Math.exp(-seconds / 1.5));
      const blows = blow(ms);
      fall?.userData.update(elapsed, eye, storm.falling, blows);
      return w;
    },
  };
}
