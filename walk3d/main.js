// The page: draws the world, moves the clock, takes drags and keys.
//
//   ?walk=2026-11-21   a real walk, over the whole island (walk-track.mjs)
//   ?t=6:28            start at a time in the walk (AM, New York)
//   ?speed=4           times as fast
//   ?weather=rain      clear, cloudy, rain or snow
//   ?view=first        through the trotter's eyes
//   ?later=60          the sky of 60 minutes later, to try other light
//
// The bar along the bottom scrubs through the walk. Drag looks around. Space pauses, 1 2 3 4 set the speed (1×, 4×, 16×, 60×),
// J jogs, F is first person and back, ← → jump 30 seconds, W changes the weather,
// + and - zoom the minimap,
// C puts the buildings and the trotter back as they were.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { createIsland, onIsland } from "./island.js";
import { createMinimap, islandMap, MAP, streetPicture } from "./minimap.js";
import { buildBridge, helicopter, RIVER, wayThere } from "./queensboro.js";
import { BUILD, createWorld, WEATHER } from "./scene.js";

const params = new URLSearchParams(location.search);
const kinds = Object.keys(WEATHER);
const get = async (url) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} is missing: see README.md for how to bake it`);
  return r.json();
};
const DAY_SHOWN = "2027-01-02"; // the walk to show if the address doesn't say
async function findPlace() {
  const day = /^\d{4}-\d\d-\d\d$/.exec(params.get("walk") ?? "")?.[0] ?? DAY_SHOWN;
  const image = new Image();
  image.src = "baked/streets.png";
  const [city, walk, at] = await Promise.all([get("baked/island/city.json"), get(`baked/walks/${day}.json`), get("baked/streets.json"), image.decode()]);
  const [texture, shore] = await Promise.all([new THREE.TextureLoader().loadAsync("baked/water.png"), get("baked/shore.json")]);
  const sea = { texture, shore, west: at.west, north: at.north, wide: at.water[0], high: at.water[1] };
  const island = createIsland(city, (key) => get(`baked/island/${key}.json`), sea);
  const place = onIsland(island, walk);
  return { place, map: islandMap(island, place.walk, streetPicture(image, at)) };
}
const [{ place, map }, model, bridgeData] = await Promise.all([findPlace(), new GLTFLoader().loadAsync("trotter.glb"), get("baked/queensboro.json")]);
const world = createWorld(place, model, {
  weather: kinds.includes(params.get("weather")) ? params.get("weather") : "clear",
  later: (Number(params.get("later")) || 0) * 60_000,
});
window.world = world; // for poking at from the console

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
renderer.shadowMap.enabled = true;
document.body.append(renderer.domElement);
function resize() {
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight);
  world.camera.aspect = innerWidth / innerHeight;
  world.camera.updateProjectionMatrix();
}
addEventListener("resize", resize);
resize();

const drawMinimap = createMinimap(map, document.getElementById("minimap"));
const zoomIn = document.getElementById("zoom-in");
const zoomOut = document.getElementById("zoom-out");
let zoom;
function setZoom(i) {
  zoom = Math.max(0, Math.min(MAP.zooms.length - 1, i));
  zoomIn.disabled = zoom === 0;
  zoomOut.disabled = zoom === MAP.zooms.length - 1;
}
zoomIn.addEventListener("click", () => setZoom(zoom - 1));
zoomOut.addEventListener("click", () => setZoom(zoom + 1));
setZoom(MAP.zooms.indexOf(130));

// The building colour: remembered in this browser. C puts the gray back.
const picker = document.getElementById("building-color");
const original = world.buildingColor;
const saved = localStorage.getItem("walk3d-building-color");
if (/^#[0-9a-f]{6}$/.test(saved ?? "")) world.buildingColor = saved;
picker.value = world.buildingColor;
picker.addEventListener("input", () => {
  world.buildingColor = picker.value;
  localStorage.setItem("walk3d-building-color", picker.value);
});
picker.addEventListener("change", () => picker.blur()); // give the keys back to the walk

const { start, end } = world.table;
// The walk starts in New York's morning: midnight there is 5:00 UTC.
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const midnight = Math.floor((start - 300 * MINUTE) / DAY) * DAY + 300 * MINUTE;
const clamp = (ms) => Math.max(start, Math.min(end, ms));
let ms = start;
const asked = /^(\d{1,2}):(\d\d)$/.exec(params.get("t") ?? "");
if (asked) {
  ms = clamp(midnight + (+asked[1] * 60 + +asked[2]) * 60_000);
}
let speed = Math.max(0.1, Number(params.get("speed")) || 1);
let paused = false;
const JOG = 1.75; // times the planned pace: about 2.9 m/s, a 9-minute mile
const INDOORS = 20; // a stop's few minutes pass in several seconds

// The scrubber moves the trotter through the walk, and the sky with it.
const scrubber = document.getElementById("walk-time");
const playButton = document.getElementById("play");
const walkShown = document.getElementById("walk-shown");
scrubber.max = Math.floor((end - start) / 1000);
let atBridge = false; // the button took us there: look around for as long as you like
let scrubTo = null; // jumps once a frame, however fast it's dragged
function setPaused(on) {
  paused = on;
  world.stay = paused && atBridge;
  if (!paused && atBridge) world.perch = null, viewFrom(null); // back to the trotter
  playButton.textContent = paused ? "Play" : "Pause";
}
playButton.addEventListener("click", () => setPaused(!paused));
scrubber.addEventListener("input", () => leaveBridge());
scrubber.addEventListener("input", () => (scrubTo = start + scrubber.value * 1000));
function showScrubber() {
  const second = Math.floor((ms - start) / 1000);
  if (showScrubber.shown === second) return;
  showScrubber.shown = second;
  scrubber.value = second;
  walkShown.textContent = new Date(ms).toLocaleTimeString("en-US", { timeZone: "America/New_York" });
  scrubber.setAttribute("aria-valuetext", walkShown.textContent);
}

// Time of day: the slider moves the sky, not the trotter. It keeps running
// from there; the clock puts it back to the walk's own time.
const clock = document.getElementById("clock");
const slider = document.getElementById("sky-time");
function showTime() {
  const minute = Math.floor((((ms + world.later - midnight) % DAY) + DAY) % DAY / MINUTE);
  if (showTime.shown === minute) return;
  showTime.shown = minute;
  slider.value = minute;
  const hour = Math.floor(minute / 60);
  clock.textContent = `${hour % 12 || 12}:${String(minute % 60).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
  slider.setAttribute("aria-valuetext", clock.textContent);
}
slider.addEventListener("input", () => {
  world.later = midnight + slider.value * MINUTE - ms;
  showTime();
});
clock.addEventListener("click", () => (world.later = 0));

const weatherButtons = kinds.map((kind) => {
  const b = document.createElement("button");
  b.textContent = kind;
  b.addEventListener("click", () => pickWeather(kind));
  return b;
});
document.getElementById("weather").append(...weatherButtons);
function pickWeather(kind) {
  if (kind !== world.weather) world.setWeather(kind);
  weatherButtons.forEach((b, i) => b.setAttribute("aria-pressed", kinds[i] === kind));
}
pickWeather(world.weather);

// The trotter's build, in inches and pounds: remembered like the colour.
const INCH = 0.0254;
const POUND = 0.45359237;
const heightSlider = document.getElementById("height");
const weightSlider = document.getElementById("weight");
function setBuild(inches, pounds) {
  heightSlider.value = inches;
  weightSlider.value = pounds;
  const tall = +heightSlider.value;
  document.getElementById("height-shown").textContent = `${Math.floor(tall / 12)}′${tall % 12}″`;
  document.getElementById("weight-shown").textContent = `${weightSlider.value} lb`;
  world.build = { height: tall * INCH, weight: weightSlider.value * POUND };
}
const usual = [Math.round(BUILD.height / INCH), Math.round(BUILD.weight / POUND)];
const savedBuild = /^(\d+),(\d+)$/.exec(localStorage.getItem("walk3d-build") ?? "");
setBuild(...(savedBuild ? savedBuild.slice(1).map(Number) : usual));
for (const slider of [heightSlider, weightSlider])
  slider.addEventListener("input", () => {
    setBuild(heightSlider.value, weightSlider.value);
    localStorage.setItem("walk3d-build", `${heightSlider.value},${weightSlider.value}`);
  });

// Jog: faster than the plan, so the clock runs faster too.
const jogButton = document.getElementById("jog");
function setSpeed(times) {
  speed = times;
  jogButton.setAttribute("aria-pressed", speed === JOG);
}
const toggleJog = () => setSpeed(speed === JOG ? 1 : JOG);
jogButton.addEventListener("click", toggleJog);
setSpeed(speed);

const firstPersonButton = document.getElementById("first-person");
function setFirstPerson(on) {
  world.firstPerson = on;
  firstPersonButton.setAttribute("aria-pressed", on);
}
firstPersonButton.addEventListener("click", () => setFirstPerson(!world.firstPerson));
setFirstPerson(params.get("view") === "first");

// The Queensboro Bridge, and a button that goes there.
place.city.group.add(buildBridge(bridgeData, place.city.ground));
const bridgePanel = document.getElementById("bridge");
const bridgeAt = wayThere(place.walk);
const toBridge = document.getElementById("to-bridge");
toBridge.hidden = bridgeAt === null;
toBridge.addEventListener("click", () => goToBridge("First Avenue"));
const bridgeViews = document.getElementById("bridge-views");
const viewButtons = ["First Avenue", "The river", "Helicopter"].map((from) => {
  const b = document.createElement("button");
  b.textContent = from;
  b.addEventListener("click", () => goToBridge(from));
  return b;
});
bridgeViews.append(...viewButtons);
const viewFrom = (from) => viewButtons.forEach((b) => b.setAttribute("aria-pressed", b.textContent === from));
function goToBridge(from) {
  if (!atBridge) world.later = midnight + 10 * 60 * MINUTE - bridgeAt; // it's dark when the trotter gets there: see it at 10 AM
  scrubTo = null;
  world.jump((ms = bridgeAt));
  if (from === "The river") world.perch = RIVER;
  else if (from === "Helicopter") world.perch = helicopter(matchMedia("(prefers-reduced-motion: reduce)").matches);
  else world.drag(-world.yaw - 0.45, -world.pitch - 0.3); // toward the river, and up
  atBridge = true;
  setPaused(true);
  viewFrom(from);
  bridgeViews.hidden = false;
}
// Off again: scrubbed, or jumped.
function leaveBridge() {
  atBridge = false;
  world.stay = false;
  viewFrom(null);
}

// After a click or a drag, give the keys back to the walk.
const hud = document.getElementById("hud");
const bar = document.getElementById("scrubber");
for (const part of [hud, bar, bridgePanel]) part.addEventListener("pointerup", () => setTimeout(() => document.activeElement !== picker && document.activeElement.blur()));

world.jump(ms);
let last = performance.now();
renderer.setAnimationLoop((t) => {
  const seconds = Math.min(0.1, Math.max(0, (t - last) / 1000));
  last = t;
  if (scrubTo !== null) {
    world.jump((ms = clamp(scrubTo)));
    scrubTo = null;
  }
  const walker = world.update(ms, seconds, t / 1000);
  if (!paused) ms += seconds * 1000 * (walker.stop ? Math.max(speed, INDOORS) : speed);
  if (ms >= end) world.jump((ms = start));
  renderer.shadowMap.autoUpdate = world.sun.intensity > 0; // no sun, no shadows to draw
  renderer.render(world.scene, world.camera);
  drawMinimap(walker, world.view, MAP.zooms[zoom]);
  showTime();
  showScrubber();
});

let held = null;
renderer.domElement.addEventListener("pointerdown", (e) => {
  held = [e.clientX, e.clientY];
  renderer.domElement.setPointerCapture(e.pointerId);
});
renderer.domElement.addEventListener("pointermove", (e) => {
  if (!held) return;
  world.drag((held[0] - e.clientX) * -0.005, (e.clientY - held[1]) * 0.004);
  held = [e.clientX, e.clientY];
});
for (const type of ["pointerup", "pointercancel"]) renderer.domElement.addEventListener(type, () => (held = null));
addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || [hud, bar, bridgePanel].some((part) => part.contains(e.target))) return;
  if (e.key === " ") setPaused(!paused);
  else if ("1234".includes(e.key)) setSpeed([1, 4, 16, 60][e.key - 1]);
  else if (e.key === "+" || e.key === "=") setZoom(zoom - 1);
  else if (e.key === "-") setZoom(zoom + 1);
  else if (e.key.toLowerCase() === "j") toggleJog();
  else if (e.key.toLowerCase() === "f") setFirstPerson(!world.firstPerson);
  else if (e.key === "ArrowLeft" || e.key === "ArrowRight") leaveBridge(), world.jump((ms = clamp(ms + (e.key === "ArrowLeft" ? -30_000 : 30_000))));
  else if (e.key.toLowerCase() === "c") {
    localStorage.removeItem("walk3d-building-color");
    picker.value = world.buildingColor = original;
    localStorage.removeItem("walk3d-build");
    setBuild(...usual);
  } else if (e.key.toLowerCase() === "w") pickWeather(kinds[(kinds.indexOf(world.weather) + 1) % kinds.length]);
  else return;
  e.preventDefault();
});
