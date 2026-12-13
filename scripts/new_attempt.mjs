// Starts a McTrot attempt's page: mctrot.nyc/<mctrotter>/<date>, live on
// the day (from the recorder) and its replay afterwards, at the same
// address. See recorder/README.md, "Event lifecycle".
//
//   new-attempt "<McTrotter>" <date> "<attempt name>"   # devenv
//   node scripts/new_attempt.mjs "Zach Rose" 2027-01-02 "Jan 2 attempt at under 10 hours"
//
// Writes website/<mctrotter>/<date>/index.html from
// website/templates/attempt.html, and adds the page to website/_redirects
// (its views: …/map, …/blog, …/timeline, …/stats) and website/sitemap.xml.
// Refuses if the page is already there.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mctrotterSlug } from "./mctrotter_slug.mjs";

const website = fileURLToPath(new URL("../website/", import.meta.url));
const [mctrotter, date, name] = process.argv.slice(2);
if (!mctrotter || !/^\d{4}-\d{2}-\d{2}$/.test(date ?? "") || !name) {
  console.error('usage: new-attempt "<McTrotter>" <YYYY-MM-DD> "<attempt name>"');
  console.error('  e.g. new-attempt "Zach Rose" 2027-01-02 "Jan 2 attempt at under 10 hours"');
  process.exit(2);
}

const slug = mctrotterSlug(mctrotter);
const base = `/${slug}/${date}`;
const page = join(website, slug, date, "index.html");
if (existsSync(page)) {
  console.error(`${page} is already there.`);
  process.exit(1);
}

const dateLong = new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", {
  timeZone: "UTC",
  month: "long",
  day: "numeric",
  year: "numeric",
});
const title = `${name} · ${dateLong}`;
const html = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&rsquo;");
const description = `${mctrotter}'s McTrot attempt of ${dateLong}: every McDonald's in Manhattan on foot in one go. The map, the posts, the timeline and the radio, live on the day.`;

const values = {
  "{{BASE}}": base,
  "{{BASE_JSON}}": JSON.stringify(base),
  "{{NAME}}": html(name),
  "{{NAME_HTML}}": html(name.replace(/McTrot/g, "McTROT")),
  "{{NAME_JSON}}": JSON.stringify(name),
  "{{TITLE}}": html(title),
  "{{TITLE_JSON}}": JSON.stringify(title),
  "{{DESCRIPTION}}": html(description),
  "{{MCTROTTER}}": html(mctrotter),
  "{{DATE_LONG}}": dateLong,
};
let out = readFileSync(join(website, "templates", "attempt.html"), "utf8");
for (const [key, value] of Object.entries(values)) out = out.replaceAll(key, value);
const left = out.match(/\{\{[A-Z_]+\}\}/);
if (left) throw new Error(`The template has ${left[0]}, which new-attempt doesn't fill in`);

mkdirSync(dirname(page), { recursive: true });
writeFileSync(page, out);

const redirects = join(website, "_redirects");
writeFileSync(redirects, readFileSync(redirects, "utf8").replace(/\n*$/, `\n${base}/*  ${base}/index.html  200\n`));

const sitemap = join(website, "sitemap.xml");
writeFileSync(
  sitemap,
  readFileSync(sitemap, "utf8").replace("</urlset>", `  <url><loc>https://mctrot.nyc${base}</loc></url>\n</urlset>`),
);

console.log(`Made ${base}:
  website${base}/index.html
  website/_redirects, website/sitemap.xml (added to)
Next (recorder/README.md, "Event lifecycle"): build-website, look at it,
commit. On the day, point /live at it in website/_redirects.`);
