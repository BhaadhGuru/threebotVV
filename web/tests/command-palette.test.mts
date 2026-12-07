import assert from "node:assert/strict";
import { test } from "node:test";
import { cycleFilter, parseQuery, scoreMatch, shortcutLabel } from "../src/lib/commandPalette.ts";

/** The matching titles, best first; ties keep their order (as the palette sorts its sections). */
const titles = (items: { title: string; keywords?: string }[], query: string) => items
  .map((item) => ({ title: item.title, score: scoreMatch(query, item) }))
  .filter((entry) => entry.score !== null)
  .sort((a, b) => b.score - a.score)
  .map((entry) => entry.title);

test("every query word must match, in any order, against the title or keywords", () => {
  assert.ok(scoreMatch("new bot", { title: "New Bot" }) !== null);
  assert.ok(scoreMatch("bot new", { title: "New Bot" }) !== null);
  assert.equal(scoreMatch("new room", { title: "New Bot" }), null);
  assert.ok(scoreMatch("dark", { title: "Switch to light theme", keywords: "toggle dark light theme" }) !== null);
  assert.equal(scoreMatch("", { title: "Anything" }), 0);
});

test("exact beats prefix beats word start beats substring beats fuzzy", () => {
  const items = [{ title: "Unswitched" }, { title: "S-w-i-t-c-h" }, { title: "Quick switch" }, { title: "Switch model…" }, { title: "Switch" }];
  assert.deepEqual(titles(items, "switch"), ["Switch", "Switch model…", "Quick switch", "Unswitched", "S-w-i-t-c-h"]);
});

test("multi-word and fuzzy queries find the intended action first", () => {
  const actions = [
    { title: "Open Settings" }, { title: "New Room" }, { title: "New Bot" }, { title: "Switch model…" }, { title: "Toggle sidebar" },
    { title: "Run routine: Watch prices", keywords: "run now routine" }, { title: "Run routine: Daily digest", keywords: "run now routine" },
    { title: "Switch to dark theme", keywords: "toggle dark light theme" },
  ];
  assert.equal(titles(actions, "new bot")[0], "New Bot");
  assert.equal(titles(actions, "switch mod")[0], "Switch model…");
  assert.equal(titles(actions, "run watch")[0], "Run routine: Watch prices");
  assert.deepEqual(titles(actions, "run watch"), ["Run routine: Watch prices"]);
  assert.equal(titles(actions, "dark")[0], "Switch to dark theme");
  assert.equal(titles(actions, "tgsb")[0], "Toggle sidebar", "fuzzy: the letters in order across words");
  assert.equal(titles(actions, "stngs")[0], "Open Settings");
  assert.equal(scoreMatch("wtch", { title: "Switch" }), null, "a fuzzy match starts at a word start");
});

test("a keyword match ranks below the same match in the title", () => {
  const items = [{ title: "Open Work", keywords: "inbox" }, { title: "Inbox" }];
  assert.deepEqual(titles(items, "inbox"), ["Inbox", "Open Work"]);
});

test("> at the start asks for commands only", () => {
  assert.deepEqual(parseQuery("> new bot"), { command: true, text: "new bot" });
  assert.deepEqual(parseQuery("  >dark"), { command: true, text: "dark" });
  assert.deepEqual(parseQuery(">"), { command: true, text: "" });
  assert.deepEqual(parseQuery("a > b "), { command: false, text: "a > b" });
});

test("Tab cycles the filters and wraps at either end", () => {
  const filters = ["All", "Actions", "Bots"] as const;
  assert.equal(cycleFilter(filters, "All", 1), "Actions");
  assert.equal(cycleFilter(filters, "Bots", 1), "All");
  assert.equal(cycleFilter(filters, "All", -1), "Bots");
});

test("shortcut badges use the platform's notation", () => {
  assert.equal(shortcutLabel("mod+n", true), "⌘N");
  assert.equal(shortcutLabel("mod+,", true), "⌘,");
  assert.equal(shortcutLabel("mod+alt+b", true), "⌥⌘B");
  assert.equal(shortcutLabel("mod+n", false), "Ctrl+N");
  assert.equal(shortcutLabel("mod+alt+b", false), "Ctrl+Alt+B");
});
