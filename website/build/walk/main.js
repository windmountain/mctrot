// The page: draws the world, moves the clock, takes drags and keys.
//
//   ?date=…&stop=…&stops=…   a walk made to order, by the simulator: see route.js
//   ?walk=2026-11-21   a walk that's been baked: real (walk-track.mjs) or planned
//   ?live              the walk that's on now, 20 minutes behind: see live.js
//                      or at /<mctrotter>/<date>/3d, that day's (website/_redirects)
//   ?t=6:28            start at a time in the walk (AM, New York)
//   ?speed=4           times as fast
//   ?weather=rain      clear, cloudy, rain or snow
//   ?view=first        through the trotter's eyes
//   ?later=60          the sky of 60 minutes later, to try other light
//
// hamish() in the browser's console shows or hides the secret controls: the
// building colour, first person, the time of day, rain and snow, and
// the ways to a McDonald's. Live, all the controls are secret, behind a ⋯ button.
//
// The bar along the bottom scrubs through the walk. Drag looks around. Space pauses, 1 2 3 4 set the speed (1×, 4×, 16×, 60×),
// J jogs, F is first person and back (once the secrets are out), ← → jump 30 seconds, W changes the weather,
// L goes back to live, as does dragging the bar to its end, + and - zoom the minimap,
// C puts the buildings and the trotter back as they were.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { createIsland, onIsland } from "./island.js";
import { askRecorder, attemptOf, createLive, dayOf, isOn, recorder } from "./live.js";
import { createHud, kindOf, marksAt } from "./hud.js";
import { createMinimap, islandMap, MAP, streetPicture } from "./minimap.js";
import { buildBridge } from "./queensboro.js";
import { legKey, newYork, readStops, stitch } from "./route.js";
import { createWorld, STORM, WEATHER } from "./scene.js";

const params = new URLSearchParams(location.search);
const kinds = Object.keys(WEATHER);
const get = async (url) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} is missing: see README.md for how to bake it`);
  return r.json();
};
const DAY_SHOWN = "2027-01-02"; // the walk to show if the address doesn't say
const day = dayOf(location.pathname); // /zach-rose/2027-01-01: that day's live walk
const attempt = attemptOf(location.pathname);
if (attempt) Object.assign(document.getElementById("back"), { href: attempt, hidden: false });
let live = null;
// Waits for there to be a walk to show.
async function findLive(city) {
  const loading = document.getElementById("loading");
  const base = recorder();
  live = createLive(city.stores, askRecorder(base));
  for (;;) {
    const off = "This walk isn’t on now.";
    let wait = day && !isOn(day, Date.now()) ? off : "The walk hasn’t started yet.";
    try {
      await live.ask();
      if (live.ready()) {
        if (!day || isOn(day, live.start)) return live.walk;
        wait = off;
      }
    } catch (e) {
      wait = e.opens ? `The walk opens ${new Date(e.opens).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "long", hour: "numeric", minute: "2-digit" })}.` : "The live walk can’t be reached just now. Trying again…";
    }
    loading.textContent = wait;
    await new Promise((r) => setTimeout(r, 15_000));
    if (live.replaced) location.reload();
  }
}
async function findWalk(city) {
  if (day || params.has("live")) return findLive(city);
  const stops = readStops(params);
  if (stops) {
    for (const { id } of stops) if (!city.stores.some((s) => s.id === id)) throw new Error(`There's no McDonald's number ${id} on this map. It may have closed since this link was made.`);
    const keys = [...new Set(stops.slice(1).map(({ id }, i) => legKey(stops[i].id, id)))];
    const [starts, ...legs] = await Promise.all(["starts", ...keys].map((key) => get(`baked/legs/${key}.json`)));
    return stitch(stops, city.stores, (key) => legs[keys.indexOf(key)], starts);
  }
  // On the site there are no baked walks: only the simulator's.
  if (document.documentElement.dataset.site !== undefined) throw new Error("This link has no walk in it.");
  return get(`baked/walks/${/^\d{4}-\d\d-\d\d$/.exec(params.get("walk") ?? "")?.[0] ?? DAY_SHOWN}.json`);
}
async function findPlace() {
  const image = new Image();
  image.src = "baked/streets.png";
  const cityComing = get("baked/island/city.json");
  const [city, walk, at] = await Promise.all([cityComing, cityComing.then(findWalk), get("baked/streets.json"), image.decode()]);
  const [texture, shore] = await Promise.all([new THREE.TextureLoader().loadAsync("baked/water.png"), get("baked/shore.json")]);
  const sea = { texture, shore, west: at.west, north: at.north, wide: at.water[0], high: at.water[1] };
  const island = createIsland(city, (key) => get(`baked/island/${key}.json`), sea);
  const place = onIsland(island, walk);
  return { place, map: islandMap(island, place.walk, streetPicture(image, at), live && (() => marksAt(live, place.walk, ms))) };
}
const [{ place, map }, model, bridgeData] = await Promise.all([findPlace(), new GLTFLoader().loadAsync("trotter.glb"), get("baked/queensboro.json")]);
const world = createWorld(place, model, {
  weather: kinds.includes(params.get("weather")) ? params.get("weather") : "clear",
  later: (Number(params.get("later")) || 0) * 60_000,
});
let pickedWeather = params.has("weather"); // by whoever's watching: the live weather leaves it alone
world.groundAt = (ms) => (live && !pickedWeather ? live.groundAt(ms) : null); // or else as the weather button has it
world.windAt = (ms) => (live && !pickedWeather ? live.windAt(ms) : null);
world.visibilityAt = (ms) => (live && !pickedWeather ? live.visibilityAt(ms) : null);
window.world = world; // for poking at from the console
// Remembered in this browser, on the site for the simulator's too.
document.body.classList.toggle("secrets", localStorage.getItem("hamish") === "on");
window.hamish = () => {
  const on = document.body.classList.toggle("secrets");
  if (on) localStorage.setItem("hamish", "on");
  else localStorage.removeItem("hamish");
  if (!on) setFirstPerson(false); // there'd be no way back
  return on ? "Extra controls granted" : "…";
};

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
setZoom(MAP.zooms.indexOf(1900));

// The building colour, until the page is reloaded. C puts the gray back.
const picker = document.getElementById("building-color");
const original = world.buildingColor;
picker.value = world.buildingColor;
picker.addEventListener("input", () => {
  world.buildingColor = picker.value;
});
picker.addEventListener("change", () => picker.blur()); // give the keys back to the walk

const { start } = world.table;
const end = () => (live ? Math.max(start, live.front()) : world.table.end); // a live one gets longer
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
// New York's, as the day of the first stop begins.
const midnight = newYork(new Date(world.table.stops[0]?.arrive ?? start).toLocaleDateString("en-CA", { timeZone: "America/New_York" }));
const clamp = (ms) => Math.max(start, Math.min(end(), ms));
let ms = live && !live.over ? end() : start;
let following = Boolean(live); // showing the newest there is
const asked = /^(\d{1,2}):(\d\d)$/.exec(params.get("t") ?? "");
if (asked) {
  ms = clamp(midnight + (+asked[1] * 60 + +asked[2]) * 60_000);
  following = false;
}
let speed = Math.max(0.1, Number(params.get("speed")) || 1);
let paused = false;
const JOG = 1.75; // times the planned pace: about 2.9 m/s, a 9-minute mile
const INDOORS = 20; // times as fast, while there's nothing to see at a stop

// The scrubber moves the trotter through the walk, and the sky with it.
const scrubber = document.getElementById("walk-time");
const playButton = document.getElementById("play");
const walkShown = document.getElementById("walk-shown");
scrubber.max = Math.floor((end() - start) / 1000);
let scrubTo = null; // jumps once a frame, however fast it's dragged
let ended = false; // stopped because the walk is over
function setPaused(on) {
  if (!on && ms >= end() && (!live || live.over)) world.jump((ms = start)); // Play, at the end: from the top
  if (on) setFollowing(false);
  paused = on;
  ended = false;
  if (!paused && world.parked) world.parked = false;
  playButton.textContent = paused ? "Play" : "Pause";
}
playButton.addEventListener("click", () => setPaused(!paused));
scrubber.addEventListener("input", () => {
  if (live && !live.over && +scrubber.value >= +scrubber.max) return goLive(); // all the way along
  scrubTo = start + scrubber.value * 1000;
  setFollowing(false);
});

// Live: back to the newest there is, the count, and the walk getting longer.
const drawHud = live && createHud(live, place.walk, document);
function setFollowing(on) {
  following = on && Boolean(live) && !live.over;
  const kind = document.getElementById("kind");
  kind.classList.toggle("on", following);
  kind.firstElementChild.textContent = kindOf(place.walk, following);
  kind.lastElementChild.textContent = following ? "20 min delay" : "";
}
function goLive() {
  scrubTo = null;
  world.jump((ms = end()));
  setSpeed(1);
  setPaused(false);
  setFollowing(true);
}
function showLive() {
  scrubber.max = Math.floor((end() - start) / 1000);
  drawHud(ms);
}
if (live) {
  document.body.classList.add("is-live");
  const options = document.getElementById("options");
  options.addEventListener("click", () => options.setAttribute("aria-expanded", document.body.classList.toggle("options-open")));
  live.follow(() => {
    place.grow(live.walk);
    if (live.over) setFollowing(false);
    if (live.weather && !pickedWeather) pickWeather(live.weather);
  });
}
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
  b.addEventListener("click", () => chooseWeather(kind));
  return b;
});
document.getElementById("weather").append(...weatherButtons);
function pickWeather(kind) {
  if (kind !== world.weather) world.setWeather(kind);
  weatherButtons.forEach((b, i) => b.setAttribute("aria-pressed", kinds[i] === kind));
}
// By hand: the ground goes by it too, whatever its sliders said.
function chooseWeather(kind) {
  pickedWeather = true;
  world.storm = { water: null, snow: null, wind: null, from: null, visibility: null };
  pickWeather(kind);
}
pickWeather((!pickedWeather && live?.weather) || world.weather);

// Rain and snow, one of the secret controls. The wind's, the view's and the ground's show
// what there is until they're moved, and again once a weather button's pressed.
const storm = document.getElementById("storm");
const stormSliders = [...storm.querySelectorAll("input")];
const SAID = {
  falling: (v) => `${Math.round(v * 100)}%`,
  wind: (v) => `${Math.round(v * 2.237)} mph`,
  from: (v) => `${["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(v / 45) % 8]} ${Math.round(v)}°`,
  visibility: (v) => (v < 800 ? `${Math.round(v * 0.328) * 10} ft` : `${(v / 1609).toFixed(v < 8000 ? 1 : 0)} mi`),
  water: (v) => `${v.toFixed(2)} mm`,
  snow: (v) => `${(v * 0.3937).toFixed(1)} in`, // ten times as deep as the water in it
  puddles: (v) => `${Math.round(v * 100)}`,
  shine: (v) => `${Math.round(v * 100)}%`,
  panel: (v) => v.toFixed(1),
};
function showStorm() {
  if (!storm.open) return;
  const now = world.storm;
  const [water, , , snow] = world.lying;
  Object.assign(now, world.wind, { visibility: world.visibility, water: now.water ?? water, snow: now.snow ?? snow });
  for (const slider of stormSliders) {
    const v = now[slider.name];
    if (slider !== document.activeElement) slider.value = slider.name === "visibility" ? Math.log10(v) : v;
    const said = SAID[slider.name](v);
    const shown = slider.previousElementSibling;
    if (shown.textContent !== said) shown.textContent = said;
    if (["falling", "wind", "from"].includes(slider.name)) slider.disabled = !["rain", "snow"].includes(world.weather); // nothing's falling
  }
}
for (const slider of stormSliders) slider.addEventListener("input", () => (world.storm = { [slider.name]: slider.name === "visibility" ? 10 ** slider.value : +slider.value }));
const resetStorm = () => (world.storm = STORM);
document.getElementById("storm-reset").addEventListener("click", resetStorm);

// The trotter's build, in inches and pounds: remembered in this browser.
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
const usual = [76, 230]; // 6′4″, 230 lb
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
const toggleJog = () => following || setSpeed(speed === JOG ? 1 : JOG); // live, it's the trotter's pace
jogButton.addEventListener("click", toggleJog);
setSpeed(speed);

// To just before the trotter gets to a McDonald's, the next each time.
const LEAD = 8000; // ms
document.getElementById("next-stop").addEventListener("click", () => {
  const stop = world.table.stops.find((v) => v.arrive - LEAD > ms + 500) ?? world.table.stops.at(live && !live.over ? -1 : 0);
  if (!stop) return; // live, before the first
  setFollowing(false);
  scrubTo = null;
  world.jump((ms = clamp(stop.arrive - LEAD)));
  setSpeed(1);
  setPaused(false);
});

// Outside a McDonald's, stopped, to look at the storefront: the next each
// time. Drag goes round it, and the wheel nearer or farther.
document.getElementById("park").addEventListener("click", () => {
  const middle = (v) => (v.arrive + Math.min(end(), v.depart)) / 2;
  const stop = world.table.stops.find((v) => middle(v) > ms + 500) ?? world.table.stops.at(live && !live.over ? -1 : 0);
  if (!stop) return;
  scrubTo = null;
  world.jump((ms = middle(stop)));
  setPaused(true);
  world.parked = true;
});
renderer.domElement.addEventListener("wheel", (e) => {
  if (!world.parked) return;
  e.preventDefault();
  world.dolly(Math.exp(e.deltaY * 0.0015));
}, { passive: false });

const firstPersonButton = document.getElementById("first-person");
function setFirstPerson(on) {
  world.firstPerson = on;
  firstPersonButton.setAttribute("aria-pressed", on);
}
firstPersonButton.addEventListener("click", () => setFirstPerson(!world.firstPerson));
setFirstPerson(params.get("view") === "first");

place.city.group.add(buildBridge(bridgeData, place.city.ground));

// After a click or a drag, give the keys back to the walk.
const hud = document.getElementById("hud");
const bar = document.getElementById("scrubber");
for (const part of [hud, bar]) part.addEventListener("pointerup", () => setTimeout(() => document.activeElement !== picker && document.activeElement.blur()));

setFollowing(following);
world.jump(ms);
document.getElementById("loading").remove();
let last = performance.now();
renderer.setAnimationLoop((t) => {
  const seconds = Math.min(0.1, Math.max(0, (t - last) / 1000));
  const away = t - last > 5000;
  last = t;
  if (scrubTo !== null) {
    world.jump((ms = clamp(scrubTo)));
    scrubTo = null;
  }
  const walker = world.update(ms, seconds, t / 1000);
  if (following) {
    // Back from another tab: straight to now.
    const next = away ? Math.max(ms, live.front()) : live.next(ms, seconds);
    if (next - ms > 5000) world.jump(next);
    ms = next;
  } else if (!paused) {
    // Time flies while the camera waits across the street, or in first
    // person all the time the trotter's inside.
    const until = world.firstPerson && walker.stop ? walker.stop.depart : world.idleUntil(ms);
    if (until === null) ms += seconds * 1000 * speed;
    else ms = Math.min(ms + seconds * 1000 * Math.max(speed, INDOORS), Math.max(until, ms + 1));
  }
  if (ended && ms < end()) setPaused(false); // scrubbed back from the end: carry on
  if (live && !live.over) {
    if (!following && !paused && ms >= end()) {
      ms = end();
      setSpeed(1);
      setFollowing(true); // caught up
    }
  } else if (ms >= end() && !paused) {
    ms = end();
    setPaused(true);
    ended = true;
  }
  renderer.shadowMap.autoUpdate = world.sun.intensity > 0; // no sun, no shadows to draw
  renderer.render(world.scene, world.camera);
  drawMinimap(walker, 0, MAP.zooms[zoom], world.facing);
  showTime();
  showStorm();
  if (live) showLive();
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
  if (e.metaKey || e.ctrlKey || e.altKey || hud.contains(e.target) || bar.contains(e.target)) return;
  if (e.key === " ") setPaused(!paused);
  else if ("1234".includes(e.key)) {
    if (!following) setSpeed([1, 4, 16, 60][e.key - 1]);
  } else if (e.key.toLowerCase() === "l" && live && !live.over) goLive();
  else if (e.key === "+" || e.key === "=") setZoom(zoom - 1);
  else if (e.key === "-") setZoom(zoom + 1);
  else if (e.key.toLowerCase() === "j") toggleJog();
  else if (e.key.toLowerCase() === "f" && document.body.classList.contains("secrets")) setFirstPerson(!world.firstPerson);
  else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    if (e.key === "ArrowLeft") setFollowing(false);
    if (!following) world.jump((ms = clamp(ms + (e.key === "ArrowLeft" ? -30_000 : 30_000))));
  }
  else if (e.key.toLowerCase() === "c") {
    picker.value = world.buildingColor = original;
    localStorage.removeItem("walk3d-build");
    setBuild(...usual);
    resetStorm();
  } else if (e.key.toLowerCase() === "w") chooseWeather(kinds[(kinds.indexOf(world.weather) + 1) % kinds.length]);
  else return;
  e.preventDefault();
});
