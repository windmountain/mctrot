// Turns a rigged, animated FBX into trotter.glb: the mesh, its skeleton,
// the walk and the jog, nothing else (it's drawn plain gray, so no textures).
//
//   node trotter.mjs [file.fbx] [walk clip's name] [jog clip's name]
//
// The model must face +z, as three.js and Mixamo have it. Its height and how
// far a cycle of each goes are measured and saved in the file, so the scene
// can size it and keep its feet from sliding.
import * as THREE from "three";
import { readFbx, writeGlb } from "./fbx.mjs";
import { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";

const [file = "Animated Human.fbx", walkName = "Walk", jogName = "Run"] = process.argv.slice(2);
const model = readFbx(file);

// A clip stops a frame short of where it began: end on the first frame
// again, so it loops without a hitch.
const FRAME = 1 / 30;
function looped(clipName, name) {
  const clip = model.animations.find((a) => a.name.split("|").at(-1) === clipName);
  if (!clip) throw new Error(`No clip "${clipName}": there are ${model.animations.map((a) => a.name).join(", ")}`);
  const duration = clip.duration + FRAME;
  const tracks = clip.tracks
    .filter((t) => !t.name.endsWith(".scale"))
    .map((t) => {
      const size = t.getValueSize();
      const first = [...t.values.slice(0, size)];
      if (t instanceof THREE.QuaternionKeyframeTrack) {
        // Two quaternions mean each turn: take the one nearer the last frame.
        const last = t.values.slice(-size);
        if (first.reduce((sum, v, i) => sum + v * last[i], 0) < 0) first.forEach((v, i) => (first[i] = -v));
      }
      return new t.constructor(t.name, [...t.times, duration], [...t.values, ...first]);
    });
  return new THREE.AnimationClip(name, duration, tracks);
}
const clips = [looped(walkName, "walk"), looped(jogName, "jog")];

const meshes = [];
model.traverse((o) => o.isSkinnedMesh && meshes.push(o));
for (const mesh of meshes) {
  for (const name of ["uv", "normal", "color"]) mesh.geometry.deleteAttribute(name);
  mesh.geometry = mergeVertices(mesh.geometry);
  mesh.material = new THREE.MeshStandardMaterial({ name: "gray" });
}

// Measure a cycle: the foot on the ground goes backward as fast as the
// body goes forward.
const mixer = new THREE.AnimationMixer(model);
const feet = ["LeftFoot", "RightFoot"].map((name) => {
  let bone = null;
  model.traverse((o) => o.isBone && o.name.replace(/^mixamorig:?/, "") === name && (bone = o));
  if (!bone) throw new Error(`No bone called ${name}`);
  return bone;
});
const STEPS = 120;
const v = new THREE.Vector3();
let height = 0;
const cycles = {};
for (const clip of clips) {
  mixer.stopAllAction();
  mixer.clipAction(clip).play();
  const frames = [];
  for (let i = 0; i <= STEPS; i++) {
    mixer.setTime(((i % STEPS) / STEPS) * clip.duration);
    model.updateMatrixWorld(true);
    frames.push(feet.map((f) => f.getWorldPosition(new THREE.Vector3())));
    if (clip.name !== "walk") continue;
    let low = Infinity;
    let high = -Infinity;
    for (const mesh of meshes) {
      mesh.skeleton.update();
      for (let k = 0; k < mesh.geometry.attributes.position.count; k++) {
        mesh.getVertexPosition(k, v).applyMatrix4(mesh.matrixWorld);
        low = Math.min(low, v.y);
        high = Math.max(high, v.y);
      }
    }
    height = Math.max(height, high - low);
  }
  // Only while a foot is flat on the ground: in a jog, both can be off it.
  const lowest = Math.min(...frames.flat().map((p) => p.y));
  const speeds = [];
  for (let i = 1; i <= STEPS; i++)
    for (const k of [0, 1])
      if (Math.max(frames[i][k].y, frames[i - 1][k].y) < lowest + 0.015 * height) speeds.push(frames[i - 1][k].z - frames[i][k].z);
  speeds.sort((a, b) => a - b);
  cycles[clip.name] = speeds[speeds.length >> 1] * STEPS;
}
mixer.stopAllAction();

const scene = new THREE.Scene();
scene.add(...model.children);
scene.userData = { height, cycles };
const size = await writeGlb("trotter.glb", scene, clips);
const triangles = meshes.reduce((n, m) => n + m.geometry.index.count / 3, 0);
console.log(`${triangles} triangles, ${size} KB; at 1.8 m tall:`);
for (const { name, duration } of clips) {
  const far = (1.8 * cycles[name]) / height;
  console.log(`  ${name}: ${far.toFixed(2)} m in ${duration.toFixed(2)} s, ${(far / duration).toFixed(1)} m/s`);
}
