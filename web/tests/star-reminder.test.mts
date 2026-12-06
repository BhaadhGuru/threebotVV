import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk } from "./support.mts";

// The one-time "Star Threebot on GitHub" card: hidden until a Bot has answered, and gone for good once
// Star or × is clicked.
const channels: MessageChannel[] = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() { super(); channels.push(this); }
};
const window = domWindow(new Window({ url: "http://star-reminder.test" }));
for (const key of ["window", "document", "navigator", "localStorage", "HTMLElement", "Event", "ResizeObserver"]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/** The gateway's settings file: PUT /api/settings merges into it, as the real gateway does. */
let saved: Record<string, unknown> = {};
const puts: Record<string, unknown>[] = [];
globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  if (String(input).endsWith("/api/settings") && init?.method === "PUT") {
    const patch = JSON.parse(String(init.body));
    puts.push(patch);
    saved = { ...saved, ...patch };
    return new Response(JSON.stringify(saved), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (String(input).endsWith("/api/settings")) return new Response(JSON.stringify(saved), { status: 200, headers: { "content-type": "application/json" } });
  return new Response("{}", { status: 404 });
};

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false, logLevel: "silent", define: { "process.env.NODE_ENV": '"development"' },
  plugins: [{
    name: "star-reminder-test",
    resolveId: (id) => id.endsWith("virtual:star-reminder") ? "\0star-reminder" : undefined,
    load: (id) => id === "\0star-reminder" ? `
      export { createElement, act } from "react";
      export { createRoot } from "react-dom/client";
      export { StarReminder } from ${JSON.stringify(join(src, "components/StarReminder.tsx"))};
      export { hasCompletedReply, starReminderDue, STAR_URL, STAR_DISMISSED_KEY } from ${JSON.stringify(join(src, "lib/starReminder.ts"))};
      export { useApp } from ${JSON.stringify(join(src, "store.ts"))};` : undefined,
  }],
  ssr: { noExternal: true }, build: { ssr: "virtual:star-reminder", write: false },
});
const directory = await mkdtemp(join(tmpdir(), "star-reminder-test-"));
const file = join(directory, "star-reminder.mjs");
await writeFile(file, entryChunk(bundle).code);
const { createElement: h, act, createRoot, StarReminder, hasCompletedReply, starReminderDue, STAR_URL, STAR_DISMISSED_KEY, useApp } = await import(pathToFileURL(file).href);
after(async () => {
  for (const channel of channels) { channel.port1.close(); channel.port2.close(); }
  await window.happyDOM.close();
  await rm(directory, { recursive: true });
});

const bot = { slug: "alpha", name: "Alpha", mainThreadId: "t-alpha" };
const thread = (over: Record<string, unknown> = {}) => ({ id: "t-alpha", latestRunCompletedAt: null, ...over });
const finished = thread({ latestRunCompletedAt: "2026-12-06T10:00:00Z" });
const running = thread({ latestRunCompletedAt: null });
const reply = { "t-alpha": { kind: "text", role: "assistant", text: "Done", at: "2026-12-06T10:00:00Z" } };
const asked = { "t-alpha": { kind: "text", role: "user", text: "Hi", at: "2026-12-06T09:59:00Z" } };
/** A Bot that has answered: its turn finished and its roster line is the reply. */
const answered = { threads: { "t-alpha": finished }, previews: reply };
const settings = (over: Record<string, unknown> = {}) => ({ sections: [], beta: { projects: false }, ...over });

beforeEach(() => {
  localStorage.clear();
  saved = {};
  puts.length = 0;
});

/** Mount the card on a fresh root with this state; returns the root and the card (or null). */
async function mount(state: Record<string, unknown>) {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => {
    useApp.setState({ settings: settings(), bots: { alpha: bot }, threads: {}, previews: {}, ...state });
    root.render(h(StarReminder));
  });
  return { root, card: () => document.querySelector(".star-reminder") };
}

test("real usage means a Bot's finished turn ended with its reply", () => {
  const used = (bots, threads, previews) => hasCompletedReply(bots, threads, previews);
  assert.equal(used({}, {}, {}), false, "no Bots");
  assert.equal(used({ alpha: bot }, {}, {}), false, "no conversation yet");
  assert.equal(used({ alpha: bot }, { "t-alpha": thread() }, {}), false, "empty conversation");
  assert.equal(used({ alpha: bot }, { "t-alpha": finished }, asked), false, "only the user has spoken");
  assert.equal(used({ alpha: bot }, { "t-alpha": running }, reply), false, "reply still streaming");
  assert.equal(used({ alpha: bot }, {}, reply), false, "a cached roster line alone, before the conversation loads");
  assert.equal(used({ alpha: bot }, { "t-alpha": finished }, { "t-alpha": { ...reply["t-alpha"], kind: "sent", text: "Messaged Beta: hi" } }), false, "messaged another Bot");
  assert.equal(used({ alpha: bot }, { "t-alpha": finished }, reply), true);
  assert.equal(used({ alpha: { ...bot, mainThreadId: null } }, { "t-alpha": finished }, reply), false, "someone else's thread");
});

test("due only with loaded settings, real usage and no dismissal", () => {
  assert.equal(starReminderDue(null, true, false), false, "settings still loading");
  assert.equal(starReminderDue(settings(), false, false), false);
  assert.equal(starReminderDue(settings(), true, false), true);
  assert.equal(starReminderDue(settings({ starReminderDismissed: true }), true, false), false);
  assert.equal(starReminderDue(settings(), true, true), false);
});

test("hidden on a cold or empty load, shown once a Bot has answered", async () => {
  const { root, card } = await mount({ settings: null });
  try {
    assert.equal(card(), null, "before settings load");
    await act(async () => useApp.setState({ settings: settings() }));
    assert.equal(card(), null, "no conversation yet");
    await act(async () => useApp.setState({ threads: { "t-alpha": running }, previews: asked }));
    assert.equal(card(), null, "first turn still running");
    await act(async () => useApp.setState(answered));
    assert.ok(card(), "shown after a completed reply");
    assert.match(card()!.textContent ?? "", /Enjoying Threebot\?/);
    assert.ok(card()!.querySelector('a[aria-label="Star Threebot on GitHub"]'));
    // The next turn starting doesn't make it flicker away.
    await act(async () => useApp.setState({ threads: { "t-alpha": running }, previews: asked }));
    assert.ok(card(), "stays while the next turn runs");
  } finally {
    await act(async () => root.unmount());
  }
});

test("Star opens GitHub in a new tab and never shows the card again", async () => {
  const { root, card } = await mount(answered);
  try {
    const star = card()!.querySelector<HTMLAnchorElement>("a")!;
    assert.equal(star.getAttribute("href"), STAR_URL);
    assert.equal(star.getAttribute("target"), "_blank");
    assert.equal(star.getAttribute("rel"), "noopener noreferrer");
    // Keep happy-dom from navigating; the app's handler still runs.
    star.addEventListener("click", (event) => event.preventDefault());
    await act(async () => star.click());
    assert.equal(card(), null);
    assert.deepEqual(puts, [{ starReminderDismissed: true }]);
    assert.equal(localStorage.getItem(STAR_DISMISSED_KEY), "1");
    assert.equal(useApp.getState().settings.starReminderDismissed, true);
  } finally {
    await act(async () => root.unmount());
  }
  // A reload on this device, and another device that only has the gateway's settings.
  const reload = await mount({ settings: settings(), ...answered });
  try { assert.equal(reload.card(), null, "this browser remembers"); } finally { await act(async () => reload.root.unmount()); }
  localStorage.clear();
  const other = await mount({ settings: settings({ starReminderDismissed: true }), ...answered });
  try { assert.equal(other.card(), null, "the gateway remembers"); } finally { await act(async () => other.root.unmount()); }
});

test("× dismisses for good, even when the gateway can't save it", async () => {
  const { root, card } = await mount(answered);
  try {
    await act(async () => card()!.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')!.click());
    assert.equal(card(), null);
    assert.deepEqual(puts, [{ starReminderDismissed: true }]);
    assert.equal(useApp.getState().settings.starReminderDismissed, true);
  } finally {
    await act(async () => root.unmount());
  }
  // The gateway refused the save: this browser still keeps it away after a reload.
  const refusing = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => init?.method === "PUT" ? new Response("{}", { status: 500 }) : refusing(input, init);
  try {
    localStorage.clear();
    saved = {};
    const again = await mount({ settings: settings(), ...answered });
    try {
      await act(async () => again.card()!.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')!.click());
      assert.equal(again.card(), null);
    } finally { await act(async () => again.root.unmount()); }
    const reload = await mount({ settings: settings(), ...answered });
    try { assert.equal(reload.card(), null); } finally { await act(async () => reload.root.unmount()); }
  } finally {
    globalThis.fetch = refusing;
  }
});

test("a device with a stale copy asks the gateway first, and stays quiet if another device dismissed it", async () => {
  saved = { starReminderDismissed: true };
  const { root, card } = await mount({ settings: settings(), ...answered });
  try {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.equal(card(), null);
    assert.equal(localStorage.getItem(STAR_DISMISSED_KEY), "1", "remembered here too");
    assert.deepEqual(puts, []);
  } finally {
    await act(async () => root.unmount());
  }
});
