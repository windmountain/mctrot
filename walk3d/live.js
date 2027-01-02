// The live walk, for the page: asks the recorder for the next bit, and says
// what moment to show. The recorder (recorder/api/src/walk.ts) keeps it all 20
// minutes behind; this stays a little behind that, so the next bit has come
// by the time it's needed.
const EVERY = 15_000; // ms between asking
const SPARE = 60_000; // ms behind the newest that can be shown: one missed answer, and the recorder's own steps
const SETTLED = 15_000; // ms: the last few seconds can still change a little, as the pace is evened out
export const CATCH_UP = 1.75; // times real time, as fast as the trotter jogs
const TOO_FAR = 10 * 60_000; // ms: farther behind than this, jump. The worst on Nov 21 was 6 minutes

export const recorder = (host = location.hostname) => (["localhost", "127.0.0.1"].includes(host) ? "http://localhost:3000" : "https://api.mctrot.nyc");

// At /<mctrotter>/<date>/3d (or without the 3d, a test walk's), the live walk,
// but only that day's: the date, or null.
export const dayOf = (path) => /^\/[a-z0-9-]+\/(\d{4}-\d\d-\d\d)(\/3d)?\/?$/.exec(path)?.[1] ?? null;
// The attempt's page, which has the map, the blog and the rest, or null.
export const attemptOf = (path) => (dayOf(path) && /^(.*)\/3d\/?$/.exec(path)?.[1]) || null;
export const isOn = (day, ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" }) === day;

// stores: city.json's. ask: (after) => what GET /walk?after= says.
export function createLive(stores, ask, clock = () => performance.now()) {
  const live = { walk: { line: [], stops: [] }, eaten: [], total: 0, weather: null, ground: [], wind: [], visibility: [], feels: [], names: [], orders: [], jogs: [], over: false, start: null };
  let ahead = 0; // the server's clock, less ours
  let until = -Infinity;

  // Takes an answer in. Returns true if there's more to the walk than there was.
  live.take = (a) => {
    if (live.start !== null && a.start !== live.start) return (live.replaced = true), false; // another walk
    ahead = a.now - a.delay - clock();
    const { line } = live.walk;
    const fresh = a.line.filter((p) => p[2] > (line.at(-1)?.[2] ?? -Infinity));
    const stops = a.stops.flatMap((s) => {
      const store = stores.findIndex((v) => v.id === s.storeId);
      return store < 0 ? [] : [{ store, arrive: s.arrive, depart: s.depart ?? Infinity, away: s.away }];
    });
    const changed = fresh.length > 0 || JSON.stringify(stops) !== JSON.stringify(live.walk.stops) || a.over !== live.over;
    line.push(...fresh);
    live.walk.stops = stops;
    Object.assign(live, { start: a.start, eaten: a.eaten, total: a.total, weather: a.weather, ground: a.ground ?? [], wind: a.wind ?? [], visibility: a.visibility ?? [], feels: a.feels ?? [], names: a.names ?? [], orders: a.orders ?? [], jogs: a.jogs ?? [], over: a.over });
    until = a.until ?? -Infinity;
    return changed;
  };
  live.ask = async () => live.take(await ask(live.walk.line.at(-1)?.[2] ?? 0));
  // Enough to draw: a way to walk, up to a moment there is to show.
  live.ready = () => live.walk.line.length > 1 && live.front() > live.walk.line[0][2];
  // The newest moment to show.
  live.front = () => (live.over ? until : Math.min(clock() + ahead - SPARE, until - SETTLED));
  // The next moment to show, `seconds` after `ms`. If GPS came late, the trotter
  // waits, then jogs to catch up.
  live.next = (ms, seconds) => {
    const front = live.front();
    const behind = front - ms;
    if (behind > TOO_FAR) return front;
    return Math.max(ms, Math.min(front, ms + seconds * 1000 * (behind > 2000 ? CATCH_UP : 1)));
  };
  // [ts, ...] lists: the two either side of a moment, and how far between them it is.
  const around = (list, ms) => {
    const i = list.findIndex((p) => p[0] > ms);
    const [a, b] = i < 0 ? [list.at(-1), list.at(-1)] : [list[Math.max(0, i - 1)], list[i]];
    return [a, b, b[0] > a[0] ? Math.max(0, (ms - a[0]) / (b[0] - a[0])) : 0];
  };
  // The wind then, above the roofs: { speed (m/s), from (degrees) }, or null.
  live.windAt = (ms) => {
    if (!live.wind.length) return null;
    const [a, b, share] = around(live.wind, ms);
    const turn = ((b[2] - a[2] + 540) % 360) - 180; // the short way round
    return { speed: a[1] + (b[1] - a[1]) * share, from: (a[2] + turn * share + 360) % 360 };
  };
  // { temperature, feels }, °F, or null.
  live.feelsAt = (ms) => {
    if (!live.feels.length) return null;
    const [a, b, share] = around(live.feels, ms);
    return { temperature: a[1] + (b[1] - a[1]) * share, feels: a[2] + (b[2] - a[2]) * share };
  };
  // How far anyone could see then, m, or null.
  live.visibilityAt = (ms) => {
    if (!live.visibility.length) return null;
    const [a, b, share] = around(live.visibility, ms);
    return Math.max(1, a[1]) ** (1 - share) * Math.max(1, b[1]) ** share; // fog thickens by halves, not by metres
  };
  // How wet and white the pavement was then, for the world: null if no one knows.
  live.groundAt = (ms) => {
    const g = live.ground;
    if (!g.length) return null;
    const [a, b, share] = around(g, ms);
    const [rw, rs, ww, ws] = [1, 2, 3, 4].map((k) => a[k] + (b[k] - a[k]) * share);
    return { road: { water: rw, snow: rs }, walk: { water: ww, snow: ws } };
  };
  live.eatenBy = (ms) => live.eaten.filter((e) => e.eatenAt <= ms).length;
  // Keeps asking, and calls grown() when there's more.
  live.follow = async (grown) => {
    for (;;) {
      await new Promise((r) => setTimeout(r, EVERY));
      try {
        if (await live.ask()) grown();
      } catch {
        // Offline, or the recorder is: the next one will do.
      }
      if (live.replaced) return location.reload();
      if (live.over) return;
    }
  };
  return live;
}

// Asks GET /walk, with my sign-in in case the curtain's down. Throws an error
// with .opens (ISO time) if it is.
export const askRecorder = (base) => async (after) => {
  const r = await fetch(`${base}/walk?after=${after}`, { credentials: "include" });
  if (r.status === 403) throw Object.assign(new Error("The walk isn't open yet."), { opens: (await r.json()).opens });
  if (!r.ok) throw new Error("The live walk can't be reached just now.");
  return r.json();
};
