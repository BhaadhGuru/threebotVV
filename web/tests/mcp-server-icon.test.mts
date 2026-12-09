import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk } from "./support.mts";

// The real icon and sign-in card in React DOM. The gateway's /api/mcp/icons answer is the external boundary.
// React's scheduler keeps a MessageChannel open; closing it lets the test process end.
const channels: MessageChannel[] = [];
globalThis.MessageChannel = class extends MessageChannel { constructor() { super(); channels.push(this); } } as typeof globalThis.MessageChannel;
const window = domWindow(new Window({ url: "https://mcp-icon.test/chat", settings: { navigation: { disableChildFrameNavigation: true }, enableImageFileLoading: false } }));
for (const key of ["window", "document", "navigator", "history", "location", "HTMLElement", "Element", "Node", "Event", "MouseEvent", "KeyboardEvent", "localStorage", "requestAnimationFrame", "cancelAnimationFrame"]) Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false, logLevel: "silent", define: { "process.env.NODE_ENV": '"development"' },
  plugins: [{ name: "mcp-icon-test", resolveId: (id) => id.endsWith("virtual:mcp-icon") ? "\0mcp-icon" : undefined,
    load: (id) => id === "\0mcp-icon" ? `
      export { createElement, act } from "react";
      export { createRoot } from "react-dom/client";
      export { McpServerIcon } from ${JSON.stringify(src + "components/McpServerIcon.tsx")};
      export { McpSignInCard } from ${JSON.stringify(src + "components/McpSignInCard.tsx")};
      export { notifyMcpChange } from ${JSON.stringify(src + "lib/mcp.ts")};` : undefined }],
  ssr: { noExternal: true }, build: { ssr: "virtual:mcp-icon", write: false, rollupOptions: { output: { codeSplitting: false } } },
});
const directory = await mkdtemp(join(tmpdir(), "bot-mcp-icon-"));
const filename = join(directory, "mcp-icon.mjs"); await writeFile(filename, entryChunk(bundle).code);
const { createElement: h, act, createRoot, McpServerIcon, McpSignInCard, notifyMcpChange } = await import(pathToFileURL(filename).href);
after(async () => { for (const channel of channels) { channel.port1.close(); channel.port2.close(); } await window.happyDOM.close(); await rm(directory, { recursive: true }); });

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const SVG = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxNiAxNiI+PHJlY3Qgd2lkdGg9IjE2IiBoZWlnaHQ9IjE2Ii8+PC9zdmc+";
let root: { render(node: unknown): void; unmount(): void };
let host: HTMLElement;
const flush = () => new Promise((resolve) => setTimeout(resolve, 5));
const render = async (node: unknown) => act(async () => { root.render(node); await flush(); });
const icon = () => host.querySelector<HTMLElement>("[data-mcp-icon]")!;

beforeEach(() => { host = document.createElement("main"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); await flush(); document.body.replaceChildren(); mock.restoreAll(); });

test("a PNG or SVG data URL from T3 shows as the server's image, on a white tile", async () => {
  for (const src of [PNG, SVG]) {
    await render(h(McpServerIcon, { icon: src }));
    const img = icon().querySelector("img")!;
    assert.equal(icon().dataset.mcpIcon, "image");
    assert.equal(img.getAttribute("src"), src);
    assert.equal(img.getAttribute("alt"), "", "decorative: the server's name is next to it");
    assert.ok(icon().className.includes("bg-white"), "a dark mark stays visible in a dark theme");
    assert.equal(icon().getAttribute("aria-hidden"), "true");
  }
});

test("an address, a script or HTML is never loaded: the plain glyph shows instead", async () => {
  for (const src of ["https://evil.test/logo.png", "javascript:alert(1)", "data:text/html;base64,PHNjcmlwdD4=", "data:image/svg+xml,<svg onload=alert(1)>", "", null, undefined]) {
    await render(h(McpServerIcon, { icon: src }));
    assert.equal(icon().querySelector("img"), null, String(src));
    assert.equal(icon().dataset.mcpIcon, "url");
    assert.ok(icon().querySelector("svg"), "the globe glyph");
  }
  await render(h(McpServerIcon, { command: true }));
  assert.equal(icon().dataset.mcpIcon, "command", "a command server gets the terminal glyph");
});

test("an image that fails to load gives way to the glyph, and a new icon is tried again", async () => {
  await render(h(McpServerIcon, { icon: PNG }));
  await act(async () => { icon().querySelector("img")!.dispatchEvent(new window.Event("error")); await flush(); });
  assert.equal(icon().querySelector("img"), null);
  assert.equal(icon().dataset.mcpIcon, "url");
  await render(h(McpServerIcon, { icon: SVG }));
  assert.equal(icon().querySelector("img")!.getAttribute("src"), SVG);
});

test("a switched-off server's icon is dimmed", async () => {
  await render(h(McpServerIcon, { icon: PNG, dimmed: true }));
  assert.ok(icon().className.includes("opacity-55"));
});

test("the chat sign-in card shows the server's icon from the gateway, checked again in the browser", async () => {
  const asked: string[] = [];
  let answer: Record<string, string> = { calendar: PNG, docs: "javascript:alert(1)" };
  mock.method(globalThis, "fetch", async (path: string) => { asked.push(path); return new Response(JSON.stringify({ icons: answer }), { headers: { "content-type": "application/json" } }); });
  const notice = { threadId: "t", providerThreadId: "p", server: "calendar", at: "2026-01-01T00:00:00Z", itemId: "i" };
  await render(h("div", null, h(McpSignInCard, { notice }), h(McpSignInCard, { notice: { ...notice, server: "docs", itemId: "j" } })));
  const cards = [...host.querySelectorAll<HTMLElement>("[data-mcp-sign-in]")];
  assert.equal(cards[0].querySelector("[data-mcp-icon] img")!.getAttribute("src"), PNG);
  assert.equal(cards[1].querySelector("[data-mcp-icon] img"), null, "an icon that isn't an image data URL never reaches an <img>");
  assert.deepEqual(asked, ["/api/mcp/icons"], "both cards share one request");
  // After an MCP change the icons are read again.
  answer = { calendar: SVG };
  await act(async () => { notifyMcpChange(); await flush(); await flush(); });
  assert.equal(asked.length, 2);
  assert.equal(host.querySelector("[data-mcp-sign-in=calendar] [data-mcp-icon] img")!.getAttribute("src"), SVG);
});

test("the sign-in card falls back to the glyph when the gateway can't answer", async () => {
  mock.method(globalThis, "fetch", async () => new Response("{}", { status: 503 }));
  notifyMcpChange();
  await render(h(McpSignInCard, { notice: { threadId: "t", providerThreadId: "p", server: "calendar", at: "2026-01-02T00:00:00Z", itemId: "k" } }));
  assert.equal(host.querySelector("[data-mcp-icon]")!.getAttribute("data-mcp-icon"), "url");
  assert.ok(host.textContent!.includes("needs a sign-in"));
});

test("after a slow answer the icons are read once more, for the ones the gateway found meanwhile", async () => {
  let calls = 0;
  mock.method(globalThis, "fetch", async () => {
    calls++;
    if (calls === 1) await new Promise((resolve) => setTimeout(resolve, 2700));
    return new Response(JSON.stringify({ icons: calls === 1 ? {} : { calendar: PNG } }), { headers: { "content-type": "application/json" } });
  });
  notifyMcpChange();
  await render(h(McpSignInCard, { notice: { threadId: "t", providerThreadId: "p", server: "calendar", at: "2026-01-03T00:00:00Z", itemId: "s" } }));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 2900)); });
  assert.equal(icon().dataset.mcpIcon, "url", "nothing found yet");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5300)); });
  assert.equal(calls, 2, "read once more, not polled");
  assert.equal(icon().querySelector("img")!.getAttribute("src"), PNG);
});
