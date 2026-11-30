import assert from "node:assert/strict";
import { test } from "node:test";
import { availableSections } from "../src/lib/sections.ts";

test("availableSections keeps saved order and appends sections inferred from Bots and Rooms", () => {
  const sections = availableSections(
    ["Personal", "Markets"],
    {
      iris: { section: "Design" },
      vera: { section: "Design" },
      croma: { section: null },
      alba: { section: "Personal" },
    },
    {
      room1: { section: "Reviews" },
      room2: { section: "Design" },
      room3: { section: null },
    },
  );
  assert.deepEqual(sections, ["Personal", "Markets", "Design", "Reviews"]);
});

test("availableSections trims values and skips empty or missing entries", () => {
  const sections = availableSections(
    undefined,
    {
      a: { section: "  " },
      b: { section: " Design " },
      c: { section: null },
    },
  );
  assert.deepEqual(sections, ["Design"]);
});
