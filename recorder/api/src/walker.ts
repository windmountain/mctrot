// The walker: its own service (mctrot-walker, host/api.nix). Every few
// seconds it settles the next bit of the live 3D walk (src/walk.ts).
import { openDbWhenReady } from "./db.ts";
import { loadPlan } from "./plan.ts";
import { loadWalkMap, stepWalk } from "./walk.ts";

const env = process.env;
const dbPath = env.MCTROT_DB ?? "dev.sqlite";
const EVERY_MS = 10_000;
const here = (p: string) => new URL(p, import.meta.url).pathname;

const map = await loadWalkMap(env.MCTROT_WALK_CODE ?? here("../../../walk3d/"), env.MCTROT_WALK_MAP ?? here("../../walk-map/"));
const plan = loadPlan(env.MCTROT_ROUTE_PLAN || undefined);
const db = await openDbWhenReady(dbPath);

let stopping = false;
let wake = () => {};
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    stopping = true;
    wake();
  });
}

console.log(`walker: ${dbPath}, ${map.stores.length} McDonald's on the map`);
let trouble = "";
while (!stopping) {
  let more = false;
  try {
    more = stepWalk(db, plan, map, Date.now());
    trouble = "";
  } catch (err) {
    if (String(err) !== trouble) console.error("walker error", err); // once, not every 10 s
    trouble = String(err);
  }
  if (!more) await new Promise<void>((r) => ((wake = r), setTimeout(r, EVERY_MS)));
}
db.close();
