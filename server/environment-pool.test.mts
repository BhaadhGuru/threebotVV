import assert from "node:assert/strict";
import { test } from "node:test";
import { createEnvironmentPool } from "./environment-pool.mts";
import type { T3Client } from "./t3rpc.mts";

function fakeClient(label: string) {
  const calls: Array<{ tag: string; payload: object }> = [];
  let closed = false;
  const listeners: Record<string, Array<() => void>> = {};
  const client = {
    ws: {
      readyState: WebSocket.OPEN as number,
      addEventListener: (event: string, fn: () => void) => { (listeners[event] ??= []).push(fn); },
    },
    connect: async () => {},
    close: () => { closed = true; client.ws.readyState = WebSocket.CLOSED; listeners.close?.forEach((fn) => fn()); },
    call: async (tag: string, payload: object = {}) => { calls.push({ tag, payload }); return { from: label, tag, payload }; },
    dispatch: async (command: object) => { calls.push({ tag: "dispatch", payload: command }); return { ok: true, from: label }; },
    stream: (tag: string, payload: unknown, onItem: (item: unknown) => void) => {
      calls.push({ tag, payload: payload as object });
      onItem({ from: label, tag });
      return { done: Promise.resolve(), cancel: () => {} };
    },
  };
  return { client: client as unknown as T3Client, calls, isClosed: () => closed };
}

test("routes local and local environmentId to localConnect, and remote ids to isolated remote clients", async () => {
  const local = fakeClient("local");
  const remotes = new Map<string, ReturnType<typeof fakeClient>>();
  let created = 0;

  const pool = createEnvironmentPool({
    localConnect: async () => local.client,
    localDescriptor: async () => ({ environmentId: "env-local", capabilities: { peerLinks: true, linkClientPairing: true } }),
    localId: async () => "env-local",
    resolveEnvironment: async (id) => {
      if (!id) return { baseUrl: "http://127.0.0.1:3773", token: "tok-local" };
      if (id === "env-nas") return { baseUrl: "https://nas.ts.net", token: "tok-nas" };
      throw Object.assign(new Error("unknown env"), { status: 403 });
    },
    createClient: (target) => {
      created++;
      const f = fakeClient(target.baseUrl);
      remotes.set(target.baseUrl, f);
      return f.client;
    },
    fetcher: async (url) => {
      if (url.endsWith("/.well-known/t3/environment")) {
        return Response.json({ environmentId: "env-nas", capabilities: { threadImport: true, linkThreadStream: true } });
      }
      return Response.json({ ok: true, url });
    },
  });

  // Plain null, "local", and local environmentId all use the local client.
  assert.deepEqual(await pool.call(null, "ping", {}), { from: "local", tag: "ping", payload: {} });
  assert.deepEqual(await pool.call("local", "ping", {}), { from: "local", tag: "ping", payload: {} });
  assert.deepEqual(await pool.call("env-local", "ping", {}), { from: "local", tag: "ping", payload: {} });
  assert.equal(created, 0);

  // Remote calls reuse one connection per environment and detect remote capabilities independently.
  assert.deepEqual(await pool.call("env-nas", "server.getSettings", {}), { from: "https://nas.ts.net", tag: "server.getSettings", payload: {} });
  assert.deepEqual(await pool.call("env-nas", "threadHandoff.options", { threadId: "t1" }), { from: "https://nas.ts.net", tag: "threadHandoff.options", payload: { threadId: "t1" } });
  assert.equal(created, 1);

  const nasCaps = await pool.adapter("env-nas").capabilities();
  assert.equal(nasCaps.threadImport, true);
  assert.equal(nasCaps.linkThreadStream, true);

  // Invalidating closes the socket and forces a fresh connection on next call.
  pool.invalidate("env-nas");
  assert.equal(remotes.get("https://nas.ts.net")?.isClosed(), true);
  await pool.call("env-nas", "ping", {});
  assert.equal(created, 2);

  pool.closeAll();
});

test("unreachable local T3 does not block calls to an online remote environment", async () => {
  const pool = createEnvironmentPool({
    localConnect: async () => { throw new Error("local T3 down"); },
    localDescriptor: async () => null,
    localId: async () => null,
    resolveEnvironment: async (id) => {
      if (id === "env-m5") return { baseUrl: "https://m5.ts.net", token: "tok-m5" };
      throw new Error("local down");
    },
    createClient: (target) => fakeClient(target.baseUrl).client,
    fetcher: async () => Response.json({ environmentId: "env-m5" }),
  });

  await assert.rejects(pool.call("local", "ping", {}), /local T3 down/);
  assert.deepEqual(await pool.call("env-m5", "ping", {}), { from: "https://m5.ts.net", tag: "ping", payload: {} });
});
