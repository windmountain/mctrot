// Makes baked/sky.js and baked/sun.js from the recorder's own (recorder/api/src/),
// so this sky is the one /live shows.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const out = join(here, "baked");
mkdirSync(out, { recursive: true });

// sky.ts answers for five fixed squares; this version answers for any
// direction. Its tail is replaced, and nothing else.
const source = readFileSync(join(root, "recorder/api/src/sky.ts"), "utf8");
const tail = source.indexOf("  const views: [string, number, number][]");
if (tail < 0) throw new Error("recorder/api/src/sky.ts has changed: update walk3d/sky.mjs");
const skySource = `${source.slice(0, tail)}  return {
    sun: sunPos,
    color: (elevation, azimuth) => hex(looking(direction(elevation, azimuth)), adaptation),
    // How much direct sunlight gets through the air, per colour, 0 to 1;
    // null when the sun is down. Clouds aren't counted.
    sunlight: () => {
      const lit = toSun([0, EARTH_R + OBSERVER_H, 0], sun);
      return lit && transmittance(air, lit[0], lit[1], lit[2]);
    },
  };
}
`.replace("): Sky {", ") {").replace('"./sun.ts"', '"./sun.js"');
writeFileSync(join(out, "sky.js"), stripTypeScriptTypes(skySource));
writeFileSync(join(out, "sun.js"), stripTypeScriptTypes(readFileSync(join(root, "recorder/api/src/sun.ts"), "utf8")));
