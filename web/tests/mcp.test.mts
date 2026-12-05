import assert from "node:assert/strict";
import { test } from "node:test";
import { asInput, markSignedIn, onMcpChange, serverSummary, signInNotices, withoutSecrets } from "../src/lib/mcp.ts";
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
