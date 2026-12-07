import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk } from "./support.mts";

// The real optionalView helper with a loader that fails like an uncached chunk offline.
const channels = [];
globalThis.MessageChannel = class extends MessageChannel { constructor() { super(); channels.push(this); } };
const window = domWindow(new Window({ url: "http://optional-view.test" }));
for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "Event"]) Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false, logLevel: "silent", define: { "process.env.NODE_ENV": '"development"' },
  plugins: [{
    name: "optional-view-tests",
    resolveId: (id) => id.replaceAll("\\", "/").endsWith("virtual:optional-view") ? "\0optional-view" : undefined,
    load: (id) => id === "\0optional-view" ? `export { createElement, act } from "react"; export { createRoot } from "react-dom/client"; export { optionalView } from ${JSON.stringify(`${src}components/optionalView.tsx`)};` : undefined,
  }],
  ssr: { noExternal: true }, build: { ssr: "virtual:optional-view", write: false },
});
const dir = await mkdtemp(join(tmpdir(), "optional-view-test-"));
const file = join(dir, "entry.mjs"); await writeFile(file, entryChunk(bundle).code);
const { createElement: h, act, createRoot, optionalView } = await import(pathToFileURL(file).href);
after(async () => { for (const channel of channels) { channel.port1.close(); channel.port2.close(); } await window.happyDOM.close(); await rm(dir, { recursive: true, force: true }); });

test("an optional view that can't load stays inside its own fallback, and the next mount loads it", async () => {
  let online = false, calls = 0, failures = 0;
  const View = optionalView(async () => { calls++; if (!online) throw new TypeError("Failed to fetch dynamically imported module"); return ({ name }) => h("p", { id: "view" }, `Hello ${name}`); });
  const host = document.createElement("main"); document.body.append(host);
  const root = createRoot(host);
  const page = (open) => h("div", null, h("p", { id: "chat" }, "The conversation"), open && h(View, { name: "Ada", loading: h("i", { id: "loading" }), failed: h("p", { id: "failed" }, "Offline"), onFail: () => failures++ }));
  const originalError = console.error; console.error = () => {};
  try {
    await act(async () => { root.render(page(true)); await new Promise((resolve) => setTimeout(resolve, 20)); });
  } finally { console.error = originalError; }
  assert.equal(document.querySelector("#chat")?.textContent, "The conversation", "the surface around it stays");
  assert.ok(document.querySelector("#failed"), "the view shows its own fallback");
  assert.equal(failures, 1);
  online = true;
  await act(async () => { root.render(page(false)); });
  await act(async () => { root.render(page(true)); await new Promise((resolve) => setTimeout(resolve, 20)); });
  assert.equal(document.querySelector("#view")?.textContent, "Hello Ada", "reopening retries the load");
  assert.equal(calls, 2);
  await act(async () => root.unmount());
});
