// The live walk's numbers, over the 3D view: McDonald's eaten at, the one
// they're at or going to next, orders, miles, pace, time inside, and the weather.
// All of it is for the moment on show, so it goes back when the walk does.
const MILE = 1609.344;
const MINUTE = 60_000;
export const PACE = 2 * MINUTE; // the pace now is over this long: less, and every red light shows
const ENOUGH = 30_000; // ms of walking before there's a pace
const SLOWEST = 60 * MINUTE; // a mile: slower is standing about
const STAYS = 90_000; // ms an eaten order is still shown
const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

// Next is the first in the plan they haven't been to, after the last they
// have; then any that were missed.
function nextOf(live, entered) {
  const been = new Set(entered.map((s) => s.id));
  const last = live.names.findIndex((s) => s.id === entered.at(-1)?.id);
  const left = (list) => list.find((s) => !been.has(s.id));
  return left(live.names.slice(last + 1)) ?? left(live.names);
}
const eatenAtBy = (live, ms) => new Set(live.eaten.filter((e) => e.eatenAt <= ms).map((e) => e.storeId));

// For the minimap: the McDonald's that are done, and the one they're at, or next.
export function marksAt(live, walk, ms) {
  const entered = walk.stops.filter((s) => s.arrive <= ms);
  const at = entered.find((s) => ms <= s.depart);
  return { done: eatenAtBy(live, ms), next: (at ?? nextOf(live, entered))?.id ?? null };
}

// What there is to say at a moment. live: live.js's. walk: the island's table.
export function hudAt(live, walk, ms) {
  const metres = (t) => walk.at(Math.max(walk.start, Math.min(walk.end, t))).s;
  const entered = walk.stops.filter((s) => s.arrive <= ms);
  const at = entered.find((s) => ms <= s.depart) ?? null;
  const inside = entered.reduce((sum, s) => sum + Math.min(ms, s.depart) - s.arrive, 0);
  const walked = metres(ms) - metres(walk.start);
  const moving = Math.max(0, ms - walk.start - inside);
  const jogged = live.jogs.reduce((sum, [from, to]) => (from < ms ? sum + metres(Math.min(ms, to)) - metres(from) : sum), 0);

  const name = (id) => live.names.find((s) => s.id === id)?.name ?? "";
  const next = nextOf(live, entered);

  const from = Math.max(ms - PACE, walk.start, ...entered.filter((s) => s.depart < ms).map((s) => s.depart));
  const now = at || ms - from < ENOUGH ? null : paceOf(metres(ms) - metres(from), ms - from);

  const done = eatenAtBy(live, ms);
  const orders = live.orders
    .filter((o) => o.at <= ms)
    .map((o) => ({ ...o, name: name(o.storeId), answer: o.answer && o.answer.at <= ms ? o.answer : null }))
    // Not eaten: gone. Not answered, but something else from there was: that's done too.
    .filter((o) => (o.answer ? o.answer.eaten && ms - o.answer.at < STAYS : !done.has(o.storeId)));

  return {
    eaten: live.eatenBy(ms),
    total: live.total,
    at: at ? name(at.id) : null,
    next: at || !next ? null : next.name,
    orders,
    miles: walked / MILE,
    jogged: jogged / MILE,
    pace: now,
    average: moving < ENOUGH ? null : paceOf(walked, moving),
    inside,
    air: live.feelsAt(ms),
    wind: live.windAt(ms),
  };
}
// ms a mile, or null if that's no pace.
function paceOf(metres, ms) {
  const pace = (ms * MILE) / metres;
  return pace < SLOWEST ? pace : null;
}

// What's on show: a made-up walk, what's the newest there is of one that's on
// now, or anything that's been.
export const kindOf = ({ planned }, following) => (planned ? "SIMULATED" : following ? "LIVE" : "REPLAY");

// 1:02:03, or 2:03.
export function clock(ms) {
  const s = Math.floor(ms / 1000);
  const two = (n) => String(n).padStart(2, "0");
  return s < 3600 ? `${Math.floor(s / 60)}:${two(s % 60)}` : `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}
export const itemsSaid = (items) => items.map((i) => (i.qty > 1 ? `${i.name} × ${i.qty}` : i.name)).join(", ");
// All of an order's calories, if they're all known.
export const caloriesOf = (items) => (items.length && items.every((i) => i.calories !== null) ? Math.round(items.reduce((n, i) => n + i.calories, 0)) : null);

// Gives draw(ms), for every frame: it does something once a second of the walk,
// or when there's news. Trouble here never stops the walk.
export function createHud(live, walk, page) {
  const $ = (id) => page.getElementById(id);
  const say = (el, text) => el.textContent !== text && (el.textContent = text);
  const [where, whose] = $("where").children;
  const [degrees, feels, wind] = $("air").children;
  let shown = null;
  let count = null;
  let listed = "";
  let failed = false;

  function show(h) {
    say($("count"), `${h.eaten}/${h.total}`);
    if (count !== null && h.eaten > count) {
      $("count").classList.remove("up");
      void $("count").offsetWidth; // so that it plays again
      $("count").classList.add("up");
    }
    count = h.eaten;
    say(where, h.at ? "At" : "Next");
    say(whose, h.at ?? h.next ?? "");

    const key = JSON.stringify(h.orders.map((o) => [o.storeId, o.at, o.answer]));
    if (key !== listed) {
      listed = key;
      $("orders").replaceChildren(
        ...h.orders.map((o) => {
          const li = page.createElement("li");
          const b = page.createElement("b");
          const calories = caloriesOf(o.items);
          b.textContent = o.answer ? "EATEN " : "ORDERED ";
          li.className = o.answer ? "eaten" : "ordered";
          li.append(b, itemsSaid(o.items) || o.name, o.answer && calories !== null ? ` +${calories} cal` : "");
          return li;
        }),
      );
    }

    say($("miles"), h.miles.toFixed(2));
    say($("miles-split"), `walk ${(h.miles - h.jogged).toFixed(2)} · jog ${h.jogged.toFixed(2)}`);
    say($("pace"), h.pace === null ? "–" : clock(h.pace));
    say($("pace-average"), h.average === null ? "" : `avg ${clock(h.average)}`);
    say($("inside"), clock(h.inside));
    say(degrees, h.air ? `${Math.round(h.air.temperature)}°` : "");
    say(feels, h.air ? `Feels ${Math.round(h.air.feels)}°` : "");
    say(wind, h.wind ? `Wind ${Math.round(h.wind.speed * 2.237)} mph ${COMPASS[Math.round(h.wind.from / 45) % 8]}` : "");
  }

  return (ms) => {
    const key = `${Math.floor(ms / 1000)} ${live.over} ${live.orders.length} ${live.eaten.length}`;
    if (failed || key === shown) return;
    shown = key;
    try {
      show(hudAt(live, walk, ms));
    } catch (e) {
      failed = true;
      console.error("The numbers stopped:", e);
    }
  };
}
