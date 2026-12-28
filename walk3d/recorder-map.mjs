// What the recorder needs of the city to make the live walk, for its repo folder:
// recorder/walk-map/ground.gz (walkable.bin) and map.json (its size, and doors).
//
//   node recorder-map.mjs
//
// Kept in git, as the recorder is deployed from there. Needs baked/.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const baked = (p) => readFileSync(new URL(`baked/${p}`, import.meta.url));
const out = new URL("../recorder/walk-map/", import.meta.url);
const { stores } = JSON.parse(baked("island/city.json"));
mkdirSync(out, { recursive: true });
writeFileSync(new URL("ground.gz", out), gzipSync(baked("walkable.bin"), { level: 9 }));
writeFileSync(new URL("map.json", out), `${JSON.stringify({ ...JSON.parse(baked("walkable.json")), stores: stores.map(({ id, door }) => ({ id, door: door.map((c) => c / 100) })) })}\n`);
console.log(`recorder/walk-map: ${stores.length} doors`);
