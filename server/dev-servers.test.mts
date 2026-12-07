import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveServerUrls } from "./dev-servers.mts";

const interfaces = [
  { address: "192.168.1.20", kind: "lan" as const },
  { address: "100.64.0.5", kind: "tailscale" as const },
  { address: "2001:db8::1", kind: "lan" as const },
];

test("loopback never invents remote URLs", () => {
  assert.deepEqual(resolveServerUrls(3000, "127.0.0.1", interfaces), [{ kind: "localhost", url: "http://127.0.0.1:3000" }]);
});

test("wildcard only includes assigned addresses of the observed family", () => {
  assert.deepEqual(resolveServerUrls(5173, "0.0.0.0", interfaces), [
    { kind: "localhost", url: "http://127.0.0.1:5173" },
    { kind: "lan", url: "http://192.168.1.20:5173" },
    { kind: "tailscale", url: "http://100.64.0.5:5173" },
  ]);
  assert.deepEqual(resolveServerUrls(5173, "::", interfaces), [
    { kind: "localhost", url: "http://[::1]:5173" },
    { kind: "lan", url: "http://[2001:db8::1]:5173" },
  ]);
});

test("specific binds must match an assigned interface", () => {
  assert.deepEqual(resolveServerUrls(3000, "192.168.1.20", interfaces), [{ kind: "lan", url: "http://192.168.1.20:3000" }]);
  assert.deepEqual(resolveServerUrls(3000, "192.168.1.21", interfaces), []);
  assert.deepEqual(resolveServerUrls(0, "0.0.0.0", interfaces), []);
  assert.deepEqual(resolveServerUrls(3000, "localhost", interfaces), []);
});

import { discoverDevServers, macListeners, parseLinuxTcp } from "./dev-servers.mts";
import path from "node:path";

test("Linux TCP table finds only listening sockets and decodes bind address", () => {
  const table = `header\n  0: 0100007F:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000 1000 0 123 1\n  1: 00000000:1234 00000000:0000 01 00000000:00000000 00:00000000 00000000 1000 0 456 1`;
  assert.deepEqual([...parseLinuxTcp(table)], [["123", { bind: "127.0.0.1", port: 3000 }]]);
});

test("discovery associates only workspace descendants and handles errors and unsupported systems", async () => {
  const root = path.resolve("project");
  const bots = [{ slug: "a", name: "Project", workspaceRoot: root }, { slug: "remote", name: "Remote", workspaceRoot: root, environmentId: "remote" }];
  const scan = async () => [{ pid: 1, cwd: path.join(root, "web"), port: 3000, bind: "127.0.0.1" }, { pid: 2, cwd: root + "-other", port: 3001, bind: "0.0.0.0" }];
  const found = await discoverDevServers(bots, { scan, interfaces });
  assert.equal(found.status, "available");
  assert.equal(found.servers.length, 1);
  assert.equal(found.servers[0].bot, "a");
  assert.deepEqual(found.servers[0].urls, [{ kind: "localhost", url: "http://127.0.0.1:3000" }]);
  assert.equal((await discoverDevServers(bots, { scan: async () => { throw new Error("denied"); } })).status, "unavailable");
  assert.equal((await discoverDevServers(bots, { platform: "win32" })).status, "unavailable");
});

test("macOS scanner correlates lsof listeners with working directories", async () => {
  const calls: string[][] = [];
  const scan = await macListeners(undefined, async (args) => {
    calls.push(args);
    return calls.length === 1 ? "p42\ntIPv4\nn127.0.0.1:3000\np43\ntIPv6\nn*:5173\n" : "p42\nn/work/app\np43\nn/work/other\n";
  });
  assert.deepEqual(scan, [{ pid: 42, port: 3000, bind: "127.0.0.1", cwd: "/work/app" }, { pid: 43, port: 5173, bind: "::", cwd: "/work/other" }]);
  assert.equal(calls.length, 2);
});

test("Linux discovers an actual listening socket owned by the workspace process", { skip: process.platform !== "linux" }, async () => {
  const { createServer } = await import("node:net");
  const socket = createServer();
  await new Promise<void>((resolve, reject) => { socket.once("error", reject); socket.listen(0, "127.0.0.1", resolve); });
  try {
    const address = socket.address();
    assert.ok(address && typeof address !== "string");
    const result = await discoverDevServers([{ slug: "test", name: "Test", workspaceRoot: process.cwd() }], { self: -1 });
    assert.equal(result.status, "available");
    assert.ok(result.servers.some((server) => server.port === address.port && server.urls.some((url) => url.url === `http://127.0.0.1:${address.port}`)));
  } finally { await new Promise<void>((resolve) => socket.close(() => resolve())); }
});

import { createDevServerScanner, forViewer, linuxListeners, systemInterfaces, viewerReach, type Listener } from "./dev-servers.mts";

test("only processes inside a workspace have their sockets read, and nothing is scanned without a local Bot", async () => {
  const asked: string[] = [];
  const scan = async (within: (cwd: string, pid: number) => boolean) => { for (const cwd of ["/work/app/web", "/elsewhere"]) if (within(cwd, 1)) asked.push(cwd); return [] as Listener[]; };
  await discoverDevServers([{ slug: "a", name: "A", workspaceRoot: "/work/app" }], { scan, interfaces });
  assert.deepEqual(asked, ["/work/app/web"]);
  let scanned = false;
  const result = await discoverDevServers([{ slug: "r", name: "R", workspaceRoot: "/work/app", environmentId: "env-nas" }], { scan: async () => { scanned = true; return []; } });
  assert.deepEqual(result, { status: "available", servers: [] });
  assert.equal(scanned, false, "a Bot on another machine runs its servers there");
});

test("the gateway's own listener is never reported as a dev server", async () => {
  const scan = async () => [{ pid: 7, cwd: "/work/app", port: 8080, bind: "0.0.0.0" }, { pid: 8, cwd: "/work/app", port: 5173, bind: "127.0.0.1" }];
  const result = await discoverDevServers([{ slug: "a", name: "A", workspaceRoot: "/work/app" }], { scan, interfaces, self: 7 });
  assert.deepEqual(result.servers.map((server) => server.port), [5173]);
});

test("Linux skips reading sockets of processes outside every workspace", { skip: process.platform !== "linux" }, async () => {
  const { createServer } = await import("node:net");
  const socket = createServer();
  await new Promise<void>((resolve, reject) => { socket.once("error", reject); socket.listen(0, "127.0.0.1", resolve); });
  try {
    const port = (socket.address() as { port: number }).port;
    assert.ok((await linuxListeners()).some((listener) => listener.port === port));
    assert.equal((await linuxListeners(() => false)).length, 0);
  } finally { await new Promise<void>((resolve) => socket.close(() => resolve())); }
});

test("concurrent and repeated requests share one scan until it is stale", async () => {
  let scans = 0; let clock = 0;
  const scanner = createDevServerScanner(async () => [], { ttlMs: 5000, now: () => clock, discover: async () => { scans++; return { status: "available", servers: [] }; } });
  await Promise.all([scanner(), scanner(), scanner()]);
  clock = 4999; await scanner();
  assert.equal(scans, 1);
  clock = 5000; await scanner();
  assert.equal(scans, 2);
});

const req = (remoteAddress: string, headers: Record<string, string> = {}) => ({ headers: { host: "127.0.0.1:8787", ...headers }, socket: { remoteAddress } });
test("a viewer only gets addresses on networks they already reach", () => {
  const kinds = (r: ReturnType<typeof req>, context?: { tailnet: boolean }) => [...viewerReach(r, context)].sort();
  assert.deepEqual(kinds(req("127.0.0.1")), ["lan", "localhost", "tailscale"]);
  assert.deepEqual(kinds(req("::1", { host: "alpha.threebot.localhost:8787" })), ["lan", "localhost", "tailscale"]);
  assert.deepEqual(kinds(req("::ffff:192.168.1.40", { host: "192.168.1.20:8787" })), ["lan", "localhost"]);
  assert.deepEqual(kinds(req("100.101.102.103", { host: "100.64.0.5:8787" })), ["localhost", "tailscale"]);
  // Only the gateway's own tailnet listener, which only `tailscale serve` reaches, counts as Tailscale.
  assert.deepEqual(kinds(req("127.0.0.1", { "tailscale-user-login": "me@example.com", host: "box.tail.ts.net" }), { tailnet: true }), ["localhost", "tailscale"]);
  // A header never widens it: a proxy or tunnel of any kind gets the port only.
  assert.deepEqual(kinds(req("127.0.0.1", { "tailscale-user-login": "forged" })), ["localhost"]);
  assert.deepEqual(kinds(req("127.0.0.1", { "cf-ray": "x" })), ["localhost"]);
  assert.deepEqual(kinds(req("127.0.0.1", { "x-forwarded-for": "203.0.113.9" })), ["localhost"]);
  assert.deepEqual(kinds(req("127.0.0.1", { "cf-ipcountry": "NL" })), ["localhost"], "any Cloudflare header");
  assert.deepEqual(kinds(req("127.0.0.1", { "x-forwarded-port": "443" })), ["localhost"], "any forwarding header");
  assert.deepEqual(kinds(req("192.168.1.40", { "tailscale-user-login": "forged" })), ["localhost"]);
  // A loopback connection for another name is a local proxy (a tunnel or Funnel), not someone at the machine.
  assert.deepEqual(kinds(req("127.0.0.1", { host: "bots.example.com" })), ["localhost"]);
  assert.deepEqual(kinds(req("203.0.113.9", { host: "203.0.113.1" })), ["localhost"]);
});

test("a filtered answer carries no address the viewer may not see, ids included", async () => {
  const scan = async () => [{ pid: 9, cwd: "/work/app", port: 5173, bind: "192.168.1.20" }, { pid: 9, cwd: "/work/app", port: 5173, bind: "::" }];
  const discovery = await discoverDevServers([{ slug: "a", name: "A", workspaceRoot: "/work/app" }], { scan, interfaces, self: -1 });
  assert.equal(discovery.servers.length, 1, "one process on one port is one server");
  assert.deepEqual(discovery.servers[0].urls.map((url) => url.url), ["http://192.168.1.20:5173", "http://[::1]:5173", "http://[2001:db8::1]:5173"]);
  const tunnel = JSON.stringify(forViewer(discovery, viewerReach(req("127.0.0.1", { "cf-ray": "x" }))));
  for (const address of ["192.168.1.20", "2001:db8::1", "100.64.0.5"]) assert.equal(tunnel.includes(address), false, `${address} stays hidden`);
});

test("an expanded IPv6 bind matches the interface's compressed address", () => {
  assert.deepEqual(resolveServerUrls(3000, "2001:db8:0:0:0:0:0:1", interfaces), [{ kind: "lan", url: "http://[2001:db8::1]:3000" }]);
});

test("Tailscale on macOS (utunN) is found by its tailnet address; other tunnels and bridges are not LAN", () => {
  const table = {
    en0: [{ address: "192.168.1.20", internal: false }], utun3: [{ address: "100.88.1.2", internal: false }], utun4: [{ address: "10.8.0.2", internal: false }],
    docker0: [{ address: "172.17.0.1", internal: false }], "br-1a2b": [{ address: "172.18.0.1", internal: false }], tailscale0: [{ address: "100.88.1.3", internal: false }],
  } as any;
  assert.deepEqual(systemInterfaces(table), [{ address: "192.168.1.20", kind: "lan" }, { address: "100.88.1.2", kind: "tailscale" }, { address: "100.88.1.3", kind: "tailscale" }]);
});

test("a scan that outlasts the TTL is still shared until it finishes", async () => {
  let scans = 0; let clock = 0; let finish!: () => void;
  const scanner = createDevServerScanner(async () => [], { ttlMs: 5000, now: () => clock, discover: () => { scans++; return new Promise((resolve) => { finish = () => resolve({ status: "available", servers: [] }); }); } });
  const first = scanner();
  await new Promise((resolve) => setImmediate(resolve));
  clock = 60_000; const second = scanner();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(scans, 1);
  finish(); await Promise.all([first, second]);
  clock = 64_999; await scanner(); assert.equal(scans, 1);
});

test("a scoped IPv6 listener is skipped without hiding the others", async () => {
  assert.deepEqual(resolveServerUrls(3000, "fe80::1%eth0", interfaces), []);
  const scan = async () => [{ pid: 4, cwd: "/work/app", port: 3000, bind: "fe80::1%eth0" }, { pid: 5, cwd: "/work/app", port: 3001, bind: "127.0.0.1" }];
  const result = await discoverDevServers([{ slug: "a", name: "A", workspaceRoot: "/work/app" }], { scan, interfaces, self: -1 });
  assert.equal(result.status, "available");
  assert.deepEqual(result.servers.map((server) => [server.port, server.urls.length]), [[3000, 0], [3001, 1]]);
});
