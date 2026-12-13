// Serves website/build/ locally the way Netlify serves it, for previewing:
// "/live" finds live.html (Netlify's pretty URLs), and website/_redirects'
// rules apply: its rewrites (200), so an attempt's views like
// /zach-rose/2026-11-21/map work, and its redirects (301, 302), with
// :splat, so /archive/2026-11-21/map goes to the new address. No
// dependencies.
//
//   preview-website [port]   # devenv: build, serve, rebuild on save
//   serve-website [port]     # devenv: just serve build/ as it is
//   node scripts/serve_site.mjs [port]   # the same, directly
//
// The page talks to the real recorder (api.mctrot.nyc) unless you add
// ?api=http://localhost:3000 to point it at a local one.
//
// Attempts are at /<mctrotter>/<date>, e.g. McTrot 5's replay at
// /zach-rose/2026-11-21 (and /map, /blog, /timeline, /stats under it).
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../website/build/", import.meta.url));
const port = Number(process.argv[2] ?? 8000);

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml",
};

// website/_redirects' rules, in order: "/live/*  /live.html  200" (a
// rewrite) or "/a/*  /b/:splat  301" (a redirect). A status ending in "!"
// ("302!") is forced: it applies even where a file is, as on Netlify.
const rules = (await readFile(join(root, "_redirects"), "utf8").catch(() => ""))
  .split("\n")
  .map((line) => line.trim().split(/\s+/))
  .filter(([from, , status]) => from && !from.startsWith("#") && /^(200|301|302)!?$/.test(status ?? ""))
  .map(([from, to, status]) => ({
    test: new RegExp(`^${from.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "(.*)")}$`),
    to,
    status: Number(status.replace("!", "")),
    force: status.endsWith("!"),
  }));
const rewrites = rules.filter((r) => r.status === 200);

// The first rule matching the path, if it's a redirect: [status, location].
// Netlify applies a rule only where no file is, unless it's forced: the same
// here.
function redirectFor(path, fileThere) {
  const rule = rules.find((r) => r.test.test(path) && (r.force || !fileThere));
  if (!rule || rule.status === 200) return null;
  return [rule.status, rule.to.replace(":splat", rule.test.exec(path)[1] ?? "")];
}

async function isFile(path) {
  return stat(path).then((s) => s.isFile(), () => false);
}

// A request path to a real file in build/, as Netlify would find it.
async function resolveFile(pathname) {
  const path = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, "");
  for (const candidate of [path, `${path}.html`, join(path, "index.html")]) {
    if (await isFile(join(root, candidate))) return candidate;
  }
  return null;
}

// …or, failing that, where a rewrite sends it.
async function resolve(pathname) {
  const file = await resolveFile(pathname);
  if (file) return file;
  const path = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, "");
  const rewrite = rewrites.find((r) => r.test.test(path));
  return rewrite ? rewrite.to : null;
}

createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const pathname = url.pathname;
  const redirect = redirectFor(pathname, Boolean(await resolveFile(pathname)));
  if (redirect) {
    res.writeHead(redirect[0], { location: redirect[1] + url.search });
    res.end();
    return;
  }
  const file = await resolve(pathname);
  if (!file) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("Not found");
    return;
  }
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
  res.end(await readFile(join(root, file)));
})
  .on("error", (err) => {
    console.error(
      err.code === "EADDRINUSE"
        ? `Port ${port} is already in use (another server? \`lsof -nP -iTCP:${port} -sTCP:LISTEN\` shows which). Try another port: preview-website ${port + 1}`
        : err.message,
    );
    process.exit(1);
  })
  .listen(port, "127.0.0.1", () => {
    console.log(`Serving website/build/ at http://localhost:${port}/live (Ctrl-C to stop)`);
  });
