// Reading FBX and writing GLB without a browser, for trotter.mjs.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { FBXLoader } from "three/addons/loaders/FBXLoader.js";

// The bits of a browser these two expect.
globalThis.window ??= globalThis;
globalThis.document ??= { createElementNS: () => ({ addEventListener() {}, removeEventListener() {} }) };
globalThis.FileReader ??= class {
  readAsArrayBuffer(blob) {
    blob.arrayBuffer().then((b) => {
      this.result = b;
      this.onloadend();
    });
  }
};

export function readFbx(file) {
  const bytes = readFileSync(resolve(file));
  return new FBXLoader().parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), "");
}

// Writes next to this file; returns its size in KB.
export async function writeGlb(name, scene, animations = []) {
  const glb = await new GLTFExporter().parseAsync(scene, { binary: true, animations });
  writeFileSync(new URL(name, import.meta.url), Buffer.from(glb));
  return Math.round(glb.byteLength / 1024);
}
