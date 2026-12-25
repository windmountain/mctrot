// The Results page's RSS feed, built from the page itself: each row of
// website/results.html's table becomes an item. The page stays the only
// place a result is written down; build.sh runs this to make
// build/results.xml.
//
// Readers tell items apart by guid, which is "<mctrotter slug>/<finish
// date>" (zach-rose/2026-11-21): nothing about the page's layout or the
// row's wording. So the page can be restyled or restructured, and an old
// result never shows up as new, as long as this still finds each row's
// McTrotter and finish date. results_feed.test.mjs pins the guids.
//
// Upcoming attempts (the page's second table) are items too, one each,
// ending in "/upcoming" so that the result, later, is a new item. Their
// rows say when they were announced, the item's date: readers can hide or
// misplace items dated in the future.
//
// Usage: node scripts/results_feed.mjs <results.html> <out.xml>
// Tested in results_feed.test.mjs (node --test scripts/*.test.mjs).
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { mctrotterSlug } from "./mctrotter_slug.mjs";

const SITE = "https://mctrot.nyc";
const PAGE = `${SITE}/results.html`;
const FEED = `${SITE}/results.xml`;

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const decode = (s) =>
  s
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

const text = (html) => decode(html.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();

const escape = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// "November 21, 2026" → { year, month (0-11), day }
function parseDate(s) {
  const m = /^([A-Z][a-z]+) (\d{1,2}), (\d{4})$/.exec(s);
  const month = m ? MONTHS.indexOf(m[1]) : -1;
  if (month < 0) throw new Error(`Can't read the finish date ${JSON.stringify(s)}`);
  const year = Number(m[3]);
  const day = Number(m[2]);
  const check = new Date(Date.UTC(year, month, day));
  if (check.getUTCDate() !== day) throw new Error(`No such date ${JSON.stringify(s)}`);
  return { year, month, day };
}

const pad = (n) => String(n).padStart(2, "0");

// Midnight in New York that day, as RFC 822.
function pubDate({ year, month, day }) {
  const noonUtc = new Date(Date.UTC(year, month, day, 12));
  const offset = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    timeZoneName: "longOffset",
  })
    .formatToParts(noonUtc)
    .find((p) => p.type === "timeZoneName")
    .value.replace("GMT", "")
    .replace(":", "");
  const weekday = DAYS[noonUtc.getUTCDay()];
  return `${weekday}, ${pad(day)} ${MONTHS[month].slice(0, 3)} ${year} 00:00:00 ${offset || "+0000"}`;
}

export function resultRows(html) {
  const tbody = /<tbody>([\s\S]*?)<\/tbody>/.exec(html);
  if (!tbody) throw new Error("No <tbody> in the results page");
  return [...tbody[1].matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(([, row]) => {
    const cells = [...row.matchAll(/<td>([\s\S]*?)<\/td>/g)].map((c) => c[1]);
    if (cells.length !== 3) {
      throw new Error(`A results row has ${cells.length} cells, not 3: ${text(row)}`);
    }
    const [elapsed, finished, mctrotter] = cells.map(text);
    const href = /href="([^"]+)"/.exec(row);
    const date = parseDate(finished);
    return {
      elapsed,
      finished,
      mctrotter,
      link: href ? new URL(decode(href[1]), PAGE).href : PAGE,
      guid: `${mctrotterSlug(mctrotter)}/${date.year}-${pad(date.month + 1)}-${pad(date.day)}`,
      pubDate: pubDate(date),
    };
  });
}

// The rows of <table … aria-labelledby="upcoming">, if the page has one:
// <tr data-announced="2026-12-24" data-starts="4:45 AM"> with the attempt
// (linked to its page), its date and the McTrotter.
export function upcomingRows(html) {
  const table = /<table[^>]*aria-labelledby="upcoming"[^>]*>([\s\S]*?)<\/table>/.exec(html);
  const tbody = table && /<tbody>([\s\S]*?)<\/tbody>/.exec(table[1]);
  if (!tbody) return [];
  return [...tbody[1].matchAll(/<tr([^>]*)>([\s\S]*?)<\/tr>/g)].map(([, attributes, row]) => {
    const cells = [...row.matchAll(/<td>([\s\S]*?)<\/td>/g)].map((c) => text(c[1]));
    if (cells.length !== 3) {
      throw new Error(`An upcoming row has ${cells.length} cells, not 3: ${text(row)}`);
    }
    const [name, starts, mctrotter] = cells;
    const announced = /data-announced="(\d{4})-(\d{2})-(\d{2})"/.exec(attributes);
    if (!announced) throw new Error(`${name} needs a data-announced="YYYY-MM-DD"`);
    const time = /data-starts="([^"]+)"/.exec(attributes);
    const href = /href="([^"]+)"/.exec(row);
    const date = parseDate(starts);
    return {
      name,
      mctrotter,
      when: starts + (time ? `, starting at ${decode(time[1])} in New York` : ""),
      link: href ? new URL(decode(href[1]), PAGE).href : PAGE,
      guid: `${mctrotterSlug(mctrotter)}/${date.year}-${pad(date.month + 1)}-${pad(date.day)}/upcoming`,
      pubDate: pubDate({ year: Number(announced[1]), month: Number(announced[2]) - 1, day: Number(announced[3]) }),
    };
  });
}

const item = ({ title, link, guid, pubDate, description }) => `    <item>
      <title>${escape(title)}</title>
      <link>${escape(link)}</link>
      <guid isPermaLink="false">${escape(guid)}</guid>
      <pubDate>${pubDate}</pubDate>
      <description>${escape(description)}</description>
    </item>
`;

export function resultsFeed(html) {
  const meta = /<meta name="description" content="([^"]*)">/.exec(html);
  const description = meta ? decode(meta[1]) : "McTrot results.";
  const items = [
    ...upcomingRows(html).map((u) =>
      item({
        ...u,
        title: `Upcoming: ${u.name}`,
        description:
          `${u.mctrotter} will visit every McDonald’s in Manhattan on foot on ${u.when}. ` +
          "Follow along live on the day.",
      }),
    ),
    ...resultRows(html).map((r) =>
      item({
        ...r,
        title: `${r.mctrotter}: ${r.elapsed}`,
        description: `${r.mctrotter} finished on ${r.finished}: ${r.elapsed}.`,
      }),
    ),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>McTrot Results</title>
    <link>${PAGE}</link>
    <description>${escape(description)}</description>
    <language>en-us</language>
    <atom:link href="${FEED}" rel="self" type="application/rss+xml"/>
${items.join("")}  </channel>
</rss>
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) {
    console.error("Usage: node scripts/results_feed.mjs <results.html> <out.xml>");
    process.exit(2);
  }
  writeFileSync(output, resultsFeed(readFileSync(input, "utf8")));
}
