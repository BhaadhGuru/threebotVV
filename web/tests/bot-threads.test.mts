import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk } from "./support.mts";
import { fileURLToPath } from "node:url";

// The "Threads this Bot opened" card with the real store and React DOM; only the T3 transport is mocked.
const channels = [];
globalThis.MessageChannel = class extends MessageChannel { constructor() { super(); channels.push(this); } };
const window = domWindow(new Window({ url: "http://bot-threads.test" }));
for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "Event", "MouseEvent", "PointerEvent", "localStorage", "requestAnimationFrame", "cancelAnimationFrame", "IntersectionObserver"]) Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.getComputedStyle = (element) => window.getComputedStyle(element);
const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false, logLevel: "silent", define: { "process.env.NODE_ENV": '"development"' },
  plugins: [{ name: "bot-threads-test-entry", resolveId: (id) => id.endsWith("virtual:bot-threads") ? "\0bot-threads" : undefined,
    load: (id) => id === "\0bot-threads" ? `
      export { createElement, act } from "react";
      export { createRoot } from "react-dom/client";
      export * from ${JSON.stringify(`${src}components/BotThreads.tsx`)};
      export * from ${JSON.stringify(`${src}lib/botThreads.ts`)};
      export { useApp } from ${JSON.stringify(`${src}store.ts`)};
      export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};` : undefined }],
  ssr: { noExternal: true }, build: { ssr: "virtual:bot-threads", write: false },
});
const dir = await mkdtemp(join(tmpdir(), "bot-threads-"));
const file = join(dir, "entry.mjs");
await writeFile(file, entryChunk(bundle).code);
const { createElement: h, act, createRoot, BotThreadsCard, botThreadRows, launchedThreads, t3AppLink, useApp, t3 } = await import(pathToFileURL(file).href);
after(async () => { for (const c of channels) { c.port1.close(); c.port2.close(); } await window.happyDOM.close(); await rm(dir, { recursive: true, force: true }); });

const at = "2026-11-30T10:00:00.000Z";
const bot = { slug: "lab", name: "Lab", projectId: "project", mainThreadId: "main", shape: "blob", color: "blue" };
const shell = (id, extra = {}) => ({ id, projectId: "project", title: id, status: "idle", activeRunId: null, latestRunId: null, pendingRuntimeRequest: null, archivedAt: null, latestVisibleMessage: null, latestUserMessageAt: null, lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id }, createdAt: at, updatedAt: at, ...extra });
const child = (id, extra = {}) => shell(id, { lineage: { parentThreadId: "main", relationshipToParent: "subagent", rootThreadId: "main" }, ...extra });
const running = { status: "running", activityRunStatus: "running", activityRunStartedAt: at, activeRunId: "r", latestRunId: "r" };
const finished = (status) => ({ status, latestRunId: "r", latestRunCompletedAt: at });
const launch = (threadId, environmentId = null, toolName = "mcp__t3-code__t3_thread_launch") => ({
  id: `launch-${threadId}`, threadId: "main", runId: "run", ordinal: 1, status: "completed", type: "dynamic_tool", toolName, title: null, startedAt: at, completedAt: at, updatedAt: at, parentItemId: null, input: { title: threadId, ...(environmentId ? { environmentId } : {}) },
  output: { content: "{}", structuredContent: { threadId, status: "preparing" } },
});

test("launch ids come from successful t3_thread_launch and create_threads results only", () => {
  assert.deepEqual(launchedThreads([launch("mcp:a"), launch("b", "mac", "create_threads")]), [{ threadId: "mcp:a", environmentId: null }, { threadId: "b", environmentId: "mac" }]);
  const failed = { ...launch("c"), output: { isError: true, structuredContent: { threadId: "c" } } };
  const other = { ...launch("d"), toolName: "mcp__t3-code__t3_thread_send" };
  assert.deepEqual(launchedThreads([failed, other]), []);
  // What the live stream sends: acceptCompactTurnItems reduces the result to { threadId }.
  const compact = { ...launch("f"), output: { threadId: "mcp:f" }, outputOmitted: true };
  assert.deepEqual(launchedThreads([compact]), [{ threadId: "mcp:f", environmentId: null }]);
});

test("rows are the Bot's unsettled, unarchived children and launches, with status and time", () => {
  const threads = {
    main: shell("main", running),
    work: child("work", { ...running, title: "Build card" }),
    ask: child("ask", { ...running, pendingRuntimeRequest: { id: "q", kind: "user_input", blocking: true } }),
    done: child("done", finished("completed")),
    broke: child("broke", finished("failed")),
    settled: child("settled", { ...finished("completed"), settledAt: at, settledOverride: null }),
    forced: child("forced", { ...finished("completed"), settledOverride: "settled" }),
    reopened: child("reopened", { ...finished("completed"), settledAt: at, settledOverride: "active" }),
    halted: child("halted", finished("interrupted")),
    gone: child("gone", { ...finished("completed"), archivedAt: at }),
    side: shell("side", { ...running, lineage: { parentThreadId: "main", relationshipToParent: "fork", rootThreadId: "main", sideChat: true } }),
    step: child("step", { ...running, lineage: { parentThreadId: "main", relationshipToParent: "subagent", rootThreadId: "main", workflowStep: true } }),
    launched: shell("launched", running),
    stranger: shell("stranger", running),
  };
  const rows = botThreadRows(bot, threads, [launch("launched")]);
  assert.deepEqual(rows.map((r) => [r.key, r.status]), [["work", "running"], ["ask", "waiting"], ["done", "done"], ["broke", "failed"], ["reopened", "done"], ["halted", "stopped"], ["launched", "running"]]);
  assert.equal(rows[0].at, at);
  assert.equal(rows[0].title, "Build card");
});

test("remote launches resolve to their environment-keyed shell", () => {
  const key = "environment:mac:mcp%3Ax";
  const rows = botThreadRows(bot, { main: shell("main"), [key]: shell(key, { ...running, environmentId: "mac" }) }, [launch("mcp:x", "mac")]);
  assert.deepEqual(rows.map((r) => [r.key, r.threadId, r.environmentId]), [[key, "mcp:x", "mac"]]);
});

test("desktop links use the T3 app scheme, touch devices the hosted handoff", () => {
  assert.equal(t3AppLink("env 1", "mcp:a", false), "t3code://threads/env%201/mcp%3Aa");
  assert.equal(t3AppLink("env 1", "mcp:a", true), "https://app.t3.codes/threads/env%201/mcp%3Aa");
});

let root, host;
beforeEach(() => {
  t3.call = async () => ({ threads: [] });
  t3.dispatch = async () => ({ sequence: 1 });
  t3.stream = () => ({ cancel() {}, done: new Promise(() => {}), live: () => true });
  useApp.setState({ bots: { lab: bot }, threads: { main: shell("main"), work: child("work", { ...running, title: "Build card" }) }, threadData: {}, machines: [{ environmentId: "env-local", local: true }], selected: null, selectedThreadId: null });
  host = document.createElement("main"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.replaceChildren(); });
const render = () => act(async () => root.render(h(BotThreadsCard, { bot })));
const row = () => host.querySelector("a[data-thread-id='work']");

test("the card is hidden when the Bot opened nothing", async () => {
  useApp.setState({ threads: { main: shell("main") } });
  await render();
  assert.equal(host.querySelector("section"), null);
});

test("a tap opens T3; right-click opens the thread in Threebot", async () => {
  await render();
  assert.equal(host.querySelector("h3").textContent, "Threads this Bot opened");
  assert.equal(row().getAttribute("href"), "t3code://threads/env-local/work");
  assert.match(row().querySelector("span[aria-hidden]").className, /text-accent.*motion-safe:animate-pulse/, "running is accent and pulses only without reduced motion");
  const click = new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
  await act(async () => row().dispatchEvent(click));
  assert.equal(useApp.getState().selectedThreadId, null, "a plain click stays a link to T3");
  const menu = new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
  await act(async () => row().dispatchEvent(menu));
  assert.equal(menu.defaultPrevented, true);
  assert.equal(useApp.getState().selectedThreadId, "work");
});

test("a long-press opens the thread in Threebot and swallows the click that follows", async () => {
  await render();
  await act(async () => row().dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" })));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 600)));
  assert.equal(useApp.getState().selectedThreadId, "work");
  const click = new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
  await act(async () => row().dispatchEvent(click));
  assert.equal(click.defaultPrevented, true, "the release does not also open T3");
  useApp.setState({ selectedThreadId: null });
  await act(async () => row().dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" })));
  await act(async () => row().dispatchEvent(new window.PointerEvent("pointerup", { bubbles: true, pointerType: "touch" })));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 600)));
  assert.equal(useApp.getState().selectedThreadId, null, "a short tap is not a long-press");
});
