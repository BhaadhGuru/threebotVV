import assert from "node:assert/strict";
import { test } from "node:test";
import { asInput, botsOnMachine, gatewaySignIn, markSignedIn, onMcpChange, safeMcpIcon, serverSummary, signInNotices, withoutSecrets } from "../src/lib/mcp.ts";
import type { TurnItem } from "../src/lib/types.ts";

const store = new Map<string, string>();
globalThis.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } as Storage;

test("asInput keeps stored secrets by reference and never invents one", () => {
  assert.deepEqual(asInput({ enabled: true, url: "https://x.invalid/mcp", headers: { Authorization: { stored: true }, Lost: { stored: false }, Plain: "a" },
    oauth: { clientId: "id", clientSecret: { stored: true } } }, false),
  { enabled: false, url: "https://x.invalid/mcp", headers: { Authorization: { stored: true }, Plain: "a" }, oauth: { clientId: "id", clientSecret: { stored: true } } });
  assert.deepEqual(asInput({ enabled: true, command: "npx", args: ["-y", "x"], env: { TOKEN: { stored: true } } }),
    { enabled: true, command: "npx", args: ["-y", "x"], env: { TOKEN: { stored: true } } });
  assert.equal(serverSummary({ enabled: true, command: "npx", args: ["-y", "x"] }), "npx -y x");
});

test("signInNotices keeps the latest notice per server until it is signed in", () => {
  const notice = (id: string, server: string, at: string) => ({ id, threadId: "t", type: "system_notice", mcpSignIn: { server }, providerThreadId: "p", startedAt: at, updatedAt: at }) as unknown as TurnItem;
  const items = [notice("a", "calendar", "2026-01-01T00:00:00Z"), notice("b", "calendar", "2026-01-02T00:00:00Z"), notice("c", "docs", "2026-01-01T00:00:00Z"),
    { id: "d", threadId: "t", type: "system_notice", startedAt: "2026-01-03T00:00:00Z" } as unknown as TurnItem];
  const found = signInNotices(items);
  assert.deepEqual(found.map((n) => [n.server, n.itemId]), [["calendar", "b"], ["docs", "c"]]);
  let heard = 0;
  const stop = onMcpChange(() => heard++);
  markSignedIn(found[0]);
  stop();
  assert.equal(heard, 1, "open cards and banners hear the sign-in");
  assert.deepEqual(signInNotices(items).map((n) => n.server), ["docs"]);
  assert.deepEqual(signInNotices([...items, notice("e", "calendar", "2026-01-05T00:00:00Z")]).map((n) => n.server), ["calendar", "docs"]);
});

test("a server copied from another machine keeps its definition and asks for every secret again", () => {
  const copy = withoutSecrets({ enabled: true, url: "https://x.invalid/mcp", headers: { Authorization: { stored: true }, "X-Team": "a" }, oauth: { clientId: "id", clientSecret: { stored: true } } });
  assert.deepEqual(copy.headers, { Authorization: { stored: false }, "X-Team": "a" });
  assert.deepEqual(copy.oauth, { clientId: "id", clientSecret: { stored: false } });
  // Nothing claims a secret is stored here, so saving it as is sends no `{ stored: true }`.
  assert.deepEqual(asInput(copy).headers, { "X-Team": "a" });
  assert.deepEqual(withoutSecrets({ enabled: true, command: "npx", env: { TOKEN: { stored: true }, REGION: "eu" } }).env, { TOKEN: { stored: false }, REGION: "eu" });
});

test("the MCP Gateway's word on a server: signed in, wanting a sign-in, or not its business", () => {
  const list = { gateway: { supported: true, servers: [{ name: "docs", signedIn: true }, { name: "mail", signedIn: false, signInRequired: true }, { name: "wiki" }, { name: "open", signInRequired: false }, { name: "dated", signedInAt: "2026-01-01T00:00:00Z" }] } };
  assert.equal(gatewaySignIn(list, "docs"), "signed-in");
  assert.equal(gatewaySignIn(list, "dated"), "signed-in");
  assert.equal(gatewaySignIn(list, "mail"), "signed-out");
  assert.equal(gatewaySignIn(list, "wiki"), "signed-out");
  assert.equal(gatewaySignIn(list, "open"), null, "a server that needs no sign-in offers none");
  assert.equal(gatewaySignIn(list, "files"), null, "a server the gateway doesn't handle");
  assert.equal(gatewaySignIn({ gateway: { supported: false, servers: [{ name: "docs", signedIn: true }] } }, "docs"), null);
  assert.equal(gatewaySignIn({}, "docs"), null);
  assert.equal(gatewaySignIn(null, "docs"), null);
});

test("T3's gateway list: a sign-in only where the gateway can serve the server, a sign-out wherever T3 holds one", () => {
  const list = { gateway: { supported: true, enabled: true, servers: [
    { name: "docs", signIn: "signed-in" as const }, { name: "mail", signIn: "signed-out" as const }, { name: "local", signIn: "no-sign-in" as const, unavailable: "runs-locally" },
    { name: "down", signIn: "unreachable" as const }, { name: "labs", signIn: "signed-out" as const, unavailable: "labs-off" }, { name: "off", signIn: "signed-in" as const, unavailable: "turned-off" },
    // T3's word wins over an older field.
    { name: "both", signIn: "signed-out" as const, signedIn: true },
  ] } };
  assert.equal(gatewaySignIn(list, "docs"), "signed-in");
  assert.equal(gatewaySignIn(list, "mail"), "signed-out");
  assert.equal(gatewaySignIn(list, "local"), null);
  assert.equal(gatewaySignIn(list, "down"), null);
  assert.equal(gatewaySignIn(list, "labs"), null, "no sign-in while the Labs setting is off");
  assert.equal(gatewaySignIn(list, "off"), "signed-in", "a held sign-in can still be signed out of");
  assert.equal(gatewaySignIn(list, "both"), "signed-out");
});

test("only an image data URL is an MCP server icon", () => {
  for (const icon of ["data:image/png;base64,iVBORw0KGgo=", "data:image/svg+xml;base64,PHN2Zy8+", "data:image/x-icon;base64,AAABAA==", "data:image/vnd.microsoft.icon;base64,AAABAA==",
    "data:image/jpeg;base64,/9j/", "data:image/webp;base64,UklGRg==", "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E", "DATA:IMAGE/PNG;BASE64,iVBORw0KGgo="]) {
    assert.equal(safeMcpIcon(icon), icon, icon);
  }
  for (const icon of ["https://example.com/favicon.ico", "http://localhost/x.png", "//evil.test/x.png", "javascript:alert(1)", "data:text/html;base64,PHNjcmlwdD4=", "data:text/html,<script>alert(1)</script>",
    "data:image/svg+xml,<svg onload=alert(1)>", "data:image/svg+xml;utf8,<svg/>", "data:application/octet-stream;base64,AAAA", "data:image/png;base64,iVBOR w0K", "data:image/png;base64,\"x", " data:image/png;base64,iVBORw0KGgo=",
    "data:image/tiff;base64,AAAA", `data:image/png;base64,${"A".repeat(70_000)}`, "", undefined, null, 42, { src: "data:image/png;base64,AAAA" }]) {
    assert.equal(safeMcpIcon(icon), undefined, String(icon).slice(0, 60));
  }
});

test("a machine's MCP list names only the Bots it hosts, each by its project there", () => {
  const placed = (environmentId: string, projectId: string) => ({ environmentId, projectId, mainThreadId: "t", role: "active", updatedAt: "" });
  const bots = [
    { name: "Here", projectId: "p-here" },
    { name: "Local", projectId: "p-local", environmentId: "local" },
    { name: "Away", projectId: "p-away", environmentId: "env-nas" },
    { name: "Moved", projectId: "p-old", environmentId: "local", activeEnvironmentId: "env-nas" },
    { name: "Both", projectId: "p-nas", activeEnvironmentId: "env-nas", placements: { local: placed("local", "p-mac"), "env-nas": placed("env-nas", "p-nas2") } },
    { name: "Unset", projectId: null },
  ];
  const names = (environmentId?: string, localId?: string) => botsOnMachine(bots, environmentId, localId).map(({ bot, projectId }) => `${bot.name}:${projectId}`);
  assert.deepEqual(names(), ["Here:p-here", "Local:p-local", "Both:p-mac"]);
  assert.deepEqual(names("env-nas"), ["Away:p-away", "Moved:p-old", "Both:p-nas2"]);
  // Once T3 names this machine, a Bot placed or active under that id is here too.
  assert.deepEqual(botsOnMachine([{ name: "Named", projectId: "p", environmentId: "env-mac" }], undefined, "env-mac").length, 1);
  assert.deepEqual(botsOnMachine([{ name: "Named", projectId: "p", environmentId: "env-mac" }], undefined).length, 0);
  assert.deepEqual(names("env-vps"), []);
});
