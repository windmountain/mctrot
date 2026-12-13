import assert from "node:assert/strict";
import { test } from "node:test";
import { mctrotterSlug } from "./mctrotter_slug.mjs";

test("lowercase, words joined with hyphens", () => {
  assert.equal(mctrotterSlug("Zach Rose"), "zach-rose");
});

test("extra spaces and hyphens collapse", () => {
  assert.equal(mctrotterSlug("  Mary   Jane - Watson "), "mary-jane-watson");
});

test("accents are dropped, not the letters", () => {
  assert.equal(mctrotterSlug("Zoë Saldaña"), "zoe-saldana");
});

test("punctuation is dropped", () => {
  assert.equal(mctrotterSlug("Conan O'Brien, Jr."), "conan-obrien-jr");
});

test("digits stay", () => {
  assert.equal(mctrotterSlug("R2 D2"), "r2-d2");
});

test("a name with nothing usable is refused", () => {
  assert.throws(() => mctrotterSlug("麦当劳"));
});
