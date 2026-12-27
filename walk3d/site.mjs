// Puts the 3D walk into the website, at /walk/. website/build.sh runs it:
//
//   node site.mjs check         is everything baked, for the simulator's stores?
//   node site.mjs <folder>      write the page and all it loads there
//
// The page there shows only walks from links (route.js), not the baked ones.
import { execFileSync } from "node:child_process";
import { constants, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(root, p), "utf8");
const THREE = "node_modules/three/";
const DATA = ["trotter.glb", "baked/streets.json", "baked/streets.png", "baked/water.png", "baked/shore.json", "baked/queensboro.json", "baked/island/city.json", "baked/legs/starts.json"];

function check() {
  const missing = [...DATA, "baked/sky.js", `${THREE}package.json`].filter((p) => !existsSync(join(root, p)));
  if (missing.length) return `${missing.join(", ")} missing`;
  const legs = Object.keys(JSON.parse(read("../website/geo/route-legs.json")));
  const stores = new Set(JSON.parse(read("baked/island/city.json")).stores.map((s) => s.id));
  const unknown = [...new Set(legs.flatMap((k) => k.split("-")))].filter((id) => !stores.has(id));
  if (unknown.length) return `no store ${unknown.join(", ")} on the island`;
  const without = legs.filter((k) => !existsSync(join(root, `baked/legs/${k}.json`)));
  if (without.length) return `${without.length} of the legs between stores missing`;
}

// Every script main.js leads to, as [where it is, where it goes].
function scripts() {
  const found = new Set();
  const visit = (path) => {
    if (found.has(path)) return;
    found.add(path);
    const code = read(path).replace(/\/\*[\s\S]*?\*\//g, "");
    for (const [, from] of code.matchAll(/^(?:(?:import|export)\b[^;"']*?|\} )from\s*["']([^"']+)["']/gm)) {
      if (from === "three") visit(`${THREE}build/three.module.js`);
      else if (from.startsWith("three/addons/")) visit(THREE + from.replace("three/addons/", "examples/jsm/"));
      else if (from.startsWith(".")) visit(join(dirname(path), from));
      else throw new Error(`${path} imports ${from}: teach site.mjs where that is`);
    }
  };
  visit("main.js");
  return [...found];
}

function publish(out) {
  const put = (from, to = from) => {
    mkdirSync(dirname(join(out, to)), { recursive: true });
    copyFileSync(join(root, from), join(out, to), constants.COPYFILE_FICLONE);
  };
  const { version } = JSON.parse(read(`${THREE}package.json`));
  for (const path of scripts()) {
    if (!path.startsWith(THREE)) {
      put(path);
      continue;
    }
    // three.js is minified once, and kept.
    const kept = `baked/three-${version}/${path.slice(THREE.length)}`;
    if (!existsSync(join(root, kept))) {
      const small = execFileSync("terser", [join(root, path), "--module", "--compress", "--mangle"], { maxBuffer: 1e8 });
      mkdirSync(dirname(join(root, kept)), { recursive: true });
      writeFileSync(join(root, kept), small);
    }
    put(kept, `three/${path.slice(THREE.length)}`);
  }
  for (const path of DATA) put(path);
  for (const folder of ["baked/island", "baked/legs"]) for (const file of readdirSync(join(root, folder))) put(`${folder}/${file}`);

  const swap = (html, from, to) => {
    if (html.split(from).length !== 2) throw new Error(`index.html should have one ${from}`);
    return html.replace(from, () => to);
  };
  let html = read("index.html");
  html = swap(html, '<html lang="en">', '<html lang="en" data-site>');
  html = swap(html, '<meta charset="utf-8">', `<meta charset="utf-8">
<base href="/walk/">
<meta name="robots" content="noindex">
<meta name="description" content="A McTrot route from the simulator, walked in 3D.">
<meta name="theme-color" content="#0b0c10">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">`);
  html = html.replaceAll(`./${THREE}`, "./three/");
  writeFileSync(join(out, "index.html"), html);
}

const trouble = check();
if (trouble) {
  console.error(`The 3D walk isn't ready for the site: ${trouble}. Run bake-walk3d.`);
  process.exit(1);
}
if (process.argv[2] !== "check") publish(resolve(process.argv[2]));
