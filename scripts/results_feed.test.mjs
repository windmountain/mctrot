import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { resultRows, resultsFeed, upcomingRows } from "./results_feed.mjs";

const page = readFileSync(new URL("../website/results.html", import.meta.url), "utf8");

const table = (rows) => `<table><tbody>${rows}</tbody></table>`;

// These are what feed readers already have. If a change to the page or the
// parser alters them, every old result shows up in readers as new: don't
// change this list to make the test pass; make the parser give them again.
test("the published results keep their guids", () => {
  assert.deepEqual(
    resultRows(page).map((r) => r.guid),
    [
      "zach-rose/2026-11-21",
      "zach-rose/2025-11-22",
      "zach-rose/2024-11-22",
      "zach-rose/2023-12-01",
      "zach-rose/2022-11-24",
    ],
  );
});

test("a DQ keeps its DQ, as text, and its link", () => {
  const [dq] = resultRows(page);
  assert.equal(dq.elapsed, "DQ 9h 47m");
  assert.equal(dq.link, "https://mctrot.nyc/zach-rose/2026-11-21/");
});

test("a row without a link points at the results page", () => {
  assert.equal(resultRows(page)[1].link, "https://mctrot.nyc/results.html");
});

test("the guid doesn't depend on the time", () => {
  const row = (time) =>
    table(`<tr><td>${time}</td><td>January 2, 2027</td><td>Zach Rose</td></tr>`);
  assert.equal(resultRows(row("10h")).at(0).guid, resultRows(row("DQ 9h")).at(0).guid);
});

test("pubDate is midnight in New York", () => {
  const [winter] = resultRows(table("<tr><td>1h</td><td>January 2, 2027</td><td>A</td></tr>"));
  assert.equal(winter.pubDate, "Sat, 02 Jan 2027 00:00:00 -0500");
  const [summer] = resultRows(table("<tr><td>1h</td><td>July 4, 2027</td><td>A</td></tr>"));
  assert.equal(summer.pubDate, "Sun, 04 Jul 2027 00:00:00 -0400");
});

test("text is escaped", () => {
  const xml = resultsFeed(table("<tr><td>&lt;1h</td><td>January 2, 2027</td><td>Bert &amp; Ernie</td></tr>"));
  assert.match(xml, /<title>Bert &amp; Ernie: &lt;1h<\/title>/);
});

test("a date that can't be read fails", () => {
  assert.throws(() => resultRows(table("<tr><td>1h</td><td>Jan 2 2027</td><td>A</td></tr>")));
  assert.throws(() => resultRows(table("<tr><td>1h</td><td>February 30, 2027</td><td>A</td></tr>")));
});

test("a row without three cells fails", () => {
  assert.throws(() => resultRows(table("<tr><td>1h</td><td>January 2, 2027</td></tr>")));
});

test("the feed has one item per row: five results, one upcoming", () => {
  assert.equal(resultsFeed(page).match(/<item>/g).length, 6);
});

const upcoming = (attributes) =>
  table("<tr><td>1h</td><td>January 2, 2026</td><td>A</td></tr>") +
  `<table class="records" aria-labelledby="upcoming"><thead><tr><th>Attempt</th></tr></thead><tbody>
    <tr ${attributes}><td><a href="/zach-rose/2027-01-02">Mc<span>Trot</span> 5.1</a></td><td>January 2, 2027</td><td>Zach Rose</td></tr>
  </tbody></table>`;

test("an upcoming attempt is an item, dated when it was announced", () => {
  const html = upcoming('data-announced="2026-12-24" data-starts="4:45 AM"');
  assert.deepEqual(upcomingRows(html), [
    {
      name: "McTrot 5.1",
      mctrotter: "Zach Rose",
      when: "January 2, 2027, starting at 4:45 AM in New York",
      link: "https://mctrot.nyc/zach-rose/2027-01-02",
      guid: "zach-rose/2027-01-02/upcoming",
      pubDate: "Thu, 24 Dec 2026 00:00:00 -0500",
    },
  ]);
  assert.match(resultsFeed(html), /<title>Upcoming: McTrot 5\.1<\/title>/);
  assert.equal(resultRows(html).length, 1, "it isn't a result");
});

test("an upcoming attempt's guid isn't its result's", () => {
  const [result] = resultRows(table("<tr><td>9h</td><td>January 2, 2027</td><td>Zach Rose</td></tr>"));
  assert.notEqual(upcomingRows(upcoming('data-announced="2026-12-24"'))[0].guid, result.guid);
});

test("an upcoming attempt without its announcement date fails; no table is fine", () => {
  assert.throws(() => upcomingRows(upcoming("")), /data-announced/);
  assert.deepEqual(upcomingRows(table("")), []);
});
