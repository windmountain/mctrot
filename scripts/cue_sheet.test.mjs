// Run: node --test scripts/cue_sheet.test.mjs   (needs data/ for the last ones)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { directions, loadStreets, readRoute, streetName, turnOf } from "./cue_sheet.mjs";

test("street names read like the signs", () => {
  assert.equal(streetName("E  43 ST"), "E 43rd St");
  assert.equal(streetName("3 AVE"), "3rd Ave");
  assert.equal(streetName("W 112 ST"), "W 112th St");
  assert.equal(streetName("AVE OF THE AMERICAS"), "6th Ave");
});

test("left is left", () => {
  assert.equal(turnOf([0, 1], [-1, 0]), "Left"); // uptown, then west
  assert.equal(turnOf([0, -1], [-1, 0]), "Right"); // downtown, then west
  assert.equal(turnOf([0, 1], [0.2, 1]), "Continue");
  assert.equal(turnOf([0, 1], [0.6, 1]), "Bear right");
});

const { stops, legs, offs } = readRoute(readFileSync(new URL("../recorder/route-plan.gpx", import.meta.url), "utf8"));
const streets = loadStreets();
const all = legs.map((line, i) => directions(line, stops[i + 1].at, streets));
const plain = (n) => n.replace(/^[EW] (?=\d)/, "");

test("every leg goes from one McDonald's to the next", () => {
  assert.equal(legs.length, stops.length - 1);
  offs.forEach((d, i) => assert.ok(d < 70, `${stops[i].name}: ${d} m from the route`));
});

test("each street on the sheet meets the one before it", () => {
  all.forEach(({ cues }, i) =>
    cues.slice(1).forEach(({ name }, k) => {
      const before = cues[k].name;
      if (!name || !before) return;
      const meet = streets.corners.some(({ names }) => [...names].some((n) => plain(n) === plain(name)) && [...names].some((n) => plain(n) === plain(before)));
      assert.ok(meet, `${stops[i + 1].name}: ${before}, then ${name}`);
    }),
  );
});

test("the turns agree with the compass", () => {
  // Between streets and avenues of the grid, which way you turn follows from which ways you go.
  const next = { uptown: "west", west: "downtown", downtown: "east", east: "uptown" }; // a left
  for (const { cues } of all)
    cues.slice(1).forEach((c, k) => {
      if (c.turn === "Left") assert.equal(c.way, next[cues[k].way], `${cues[k].name}, then ${c.name}`);
      if (c.turn === "Right") assert.equal(cues[k].way, next[c.way], `${cues[k].name}, then ${c.name}`);
    });
});

test("even numbers are on the south side of crosstown streets", () => {
  let checked = 0;
  all.forEach(({ cues, side }, i) => {
    const [, number] = /^(\d+) [EW] \d+(?:st|nd|rd|th) S/i.exec(stops[i + 1].address) ?? [];
    const last = cues.at(-1);
    if (!number || !side || !/^([EW] )?\d+\w+ St$/.test(last.name) || !stops[i + 1].address.includes(plain(last.name).split(" ")[0])) return;
    const south = last.way === "east" ? "right" : "left";
    assert.equal(side, number % 2 ? (south === "right" ? "left" : "right") : south, stops[i + 1].address);
    checked++;
  });
  assert.ok(checked >= 4, `${checked} checked`);
});
