import { isIP } from "node:net";
import type { IncomingHttpHeaders } from "node:http";
import { readdir, readFile, readlink } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { networkInterfaces } from "node:os";
import path from "node:path";

/** A locally assigned address, with Tailscale identified by the caller, not guessed from its range. */
export type ServerInterface = { address: string; kind: "lan" | "tailscale" };
export type ServerUrl = { kind: "localhost" | "lan" | "tailscale"; url: string };

/** Resolve only addresses covered by the observed TCP bind. IPv6 wildcard is not assumed dual-stack. */
/** One spelling per address: IPv6 compressed and lowercase, so an expanded /proc bind matches an interface. */
const canonical = (address: string) => (isIP(address) === 6 ? new URL(`http://[${address}]`).hostname.slice(1, -1) : address);

export function resolveServerUrls(port: number, rawBind: string, interfaces: ServerInterface[]): ServerUrl[] {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return [];
  // A scoped (link-local) address only works with its zone, which a URL can't carry.
  const family = rawBind.includes("%") ? 0 : isIP(rawBind);
  const bind = family ? canonical(rawBind) : rawBind;
  if (!family) return [];
  const wildcard = bind === "0.0.0.0" || bind === "::";
  const loopback = bind === "::1" || (family === 4 && bind.startsWith("127."));
  const urls: ServerUrl[] = [];
  const add = (kind: ServerUrl["kind"], address: string) => {
    const host = isIP(address) === 6 ? `[${address}]` : address;
    const url = `http://${host}:${port}`;
    if (!urls.some((item) => item.url === url)) urls.push({ kind, url });
  };
  // Use the actual loopback address: localhost may resolve to a different address family.
  if (wildcard || loopback) add("localhost", family === 4 ? (loopback ? bind : "127.0.0.1") : "::1");
  if (!loopback) for (const { kind, address: raw } of interfaces) {
    if (isIP(raw) !== family) continue;
    const entry = { kind, address: canonical(raw) };
    if (entry.address === "0.0.0.0" || entry.address === "::" || entry.address === "::1" || entry.address.startsWith("127.")) continue;
    if (wildcard || entry.address === bind) add(entry.kind, entry.address);
  }
  return urls;
}


export type Listener = { pid: number; port: number; bind: string; cwd: string };
export type Workspace = { slug: string; name: string; workspaceRoot: string; environmentId?: string };
export type DiscoveredServer = { id: string; bot: string; project: string; machine: string; port: number; status: "running"; urls: ServerUrl[]; logs: string | null };

export function parseLinuxTcp(text: string, ipv6 = false): Map<string, { bind: string; port: number }> {
  const sockets = new Map<string, { bind: string; port: number }>();
  for (const line of text.split("\n").slice(1)) {
    const fields = line.trim().split(/\s+/);
    if (fields[3] !== "0A" || !fields[9]) continue;
    const [hex, portHex] = (fields[1] ?? "").split(":");
    if (!hex || !portHex || !/^[0-9A-F]+$/i.test(hex) || hex.length !== (ipv6 ? 32 : 8)) continue;
    const bytes = hex.match(/../g)!.map((s) => parseInt(s, 16));
    const ordered = ipv6 ? Array.from({ length: 4 }, (_, i) => bytes.slice(i * 4, i * 4 + 4).reverse()).flat() : bytes.reverse();
    const bind = ipv6 ? Array.from({ length: 8 }, (_, i) => ((ordered[i * 2] << 8) | ordered[i * 2 + 1]).toString(16)).join(":").replace(/^0:0:0:0:0:0:0:0$/, "::").replace(/^0:0:0:0:0:0:0:1$/, "::1") : ordered.join(".");
    const port = parseInt(portHex, 16);
    if (port > 0 && port <= 65535) sockets.set(fields[9], { bind, port });
  }
  return sockets;
}

/**
 * Skip processes that exit or cannot be inspected; table failures are reported to callers.
 * Only a process whose working directory is inside a Bot's workspace (`within`) has its sockets read,
 * and nothing is read at all when no socket is listening.
 */
export async function linuxListeners(within: (cwd: string, pid: number) => boolean = () => true, proc = "/proc"): Promise<Listener[]> {
  const [tcp, tcp6] = await Promise.all([readFile(path.join(proc, "net/tcp"), "utf8"), readFile(path.join(proc, "net/tcp6"), "utf8").catch(() => "")]);
  const sockets = new Map([...parseLinuxTcp(tcp), ...parseLinuxTcp(tcp6, true)]);
  if (!sockets.size) return [];
  const processes = await readdir(proc);
  const result: Listener[] = [];
  await Promise.all(processes.filter((name) => /^\d+$/.test(name)).map(async (name) => {
    try {
      const cwd = await readlink(path.join(proc, name, "cwd"));
      if (!within(cwd, Number(name))) return;
      const fdDir = path.join(proc, name, "fd");
      const fds = await readdir(fdDir);
      await Promise.all(fds.map(async (fd) => {
        const target = await readlink(path.join(fdDir, fd)).catch(() => "");
        const inode = /^socket:\[(\d+)\]$/.exec(target)?.[1];
        const socket = inode && sockets.get(inode);
        if (socket) result.push({ pid: Number(name), cwd, ...socket });
      }));
    } catch { /* Process exited or is inaccessible. */ }
  }));
  return result;
}

const execFileAsync = promisify(execFile);
/** macOS lsof identifies listener PIDs and their cwd in two bounded, shell-free calls. */
export async function macListeners(within: (cwd: string, pid: number) => boolean = () => true, run = async (args: string[]) => (await execFileAsync("lsof", args, { timeout: 3000, maxBuffer: 2_000_000 })).stdout): Promise<Listener[]> {
  const raw = await run(["-nP", "-iTCP", "-sTCP:LISTEN", "-Fptn"]);
  const rows: Omit<Listener, "cwd">[] = [];
  let pid = 0; let family = "";
  for (const line of raw.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("t")) family = line.slice(1);
    else if (line.startsWith("n") && pid) {
      const match = /^(.*):(\d+)$/.exec(line.slice(1));
      if (!match) continue;
      const host = match[1].replace(/^\[|\]$/g, "");
      const bind = host === "*" ? (family === "IPv6" ? "::" : "0.0.0.0") : host;
      if (isIP(bind)) rows.push({ pid, bind, port: Number(match[2]) });
    }
  }
  if (!rows.length) return [];
  const cwdRows = await run(["-nP", "-a", "-p", [...new Set(rows.map((row) => row.pid))].join(","), "-d", "cwd", "-Fpn"]);
  const cwds = new Map<number, string>(); pid = 0;
  for (const line of cwdRows.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid) cwds.set(pid, line.slice(1));
  }
  return rows.flatMap((row) => { const cwd = cwds.get(row.pid); return cwd && within(cwd, row.pid) ? [{ ...row, cwd }] : []; });
}

/** Container and VM bridges only reach this machine's own guests, never another device on the LAN. */
const VIRTUAL = /^(utun|docker|br-|veth|virbr|vmnet|vboxnet|cni|flannel|lxc|lxd|podman|kube)/i;
export function systemInterfaces(table = networkInterfaces()): ServerInterface[] {
  return Object.entries(table).flatMap(([name, entries]) => (entries ?? []).flatMap((entry): ServerInterface[] => {
    if (entry.internal || entry.address.includes("%") || /^fe80:/i.test(entry.address)) return [];
    // macOS names Tailscale's interface utunN like any VPN, so there its tailnet address is what marks it.
    if (/^tailscale/i.test(name) || (/^utun/i.test(name) && tailnetAddress(entry.address))) return [{ address: entry.address, kind: "tailscale" }];
    return VIRTUAL.test(name) ? [] : [{ address: entry.address, kind: "lan" }];
  }));
}

const inside = (root: string, cwd: string) => {
  const relative = path.relative(path.resolve(root), path.resolve(cwd));
  return !(relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative));
};

export async function discoverDevServers(workspaces: Workspace[], options: { platform?: NodeJS.Platform; scan?: (within: (cwd: string, pid: number) => boolean) => Promise<Listener[]>; interfaces?: ServerInterface[]; self?: number } = {}) {
  const platform = options.platform ?? process.platform;
  if (!options.scan && platform !== "linux" && platform !== "darwin") return { status: "unavailable" as const, servers: [] as DiscoveredServer[] };
  // A Bot active on another machine runs its servers there, so only this machine's Bots are looked for.
  const local = workspaces.filter((bot) => !bot.environmentId || bot.environmentId === "local");
  if (!local.length) return { status: "available" as const, servers: [] as DiscoveredServer[] };
  const self = options.self ?? process.pid;
  try {
    // The gateway itself can run from inside a workspace (a Bot adopted from this repo): it is not a dev server.
    const listeners = await (options.scan ?? (platform === "darwin" ? macListeners : linuxListeners))((cwd, pid) => pid !== self && local.some((bot) => inside(bot.workspaceRoot, cwd)));
    const interfaces = options.interfaces ?? systemInterfaces();
    const servers: DiscoveredServer[] = [];
    for (const listener of listeners) for (const bot of local) {
      if (listener.pid === self || !inside(bot.workspaceRoot, listener.cwd)) continue;
      // The id carries no address: viewers that may not see one get it too. One process on one port is one server.
      const id = `${bot.slug}:${listener.pid}:${listener.port}`;
      const urls = resolveServerUrls(listener.port, listener.bind, interfaces);
      const known = servers.find((s) => s.id === id);
      if (known) known.urls.push(...urls.filter((url) => !known.urls.some((item) => item.url === url.url)));
      else servers.push({ id, bot: bot.slug, project: bot.name, machine: "This machine", port: listener.port, status: "running", urls, logs: null });
    }
    return { status: "available" as const, servers: servers.sort((a, b) => a.port - b.port) };
  } catch { return { status: "unavailable" as const, servers: [] as DiscoveredServer[] }; }
}

type Discovery = Awaited<ReturnType<typeof discoverDevServers>>;

/**
 * Every open chat polls, so one scan answers them all: concurrent requests share it, and its result
 * is reused for `ttlMs`.
 */
export function createDevServerScanner(listWorkspaces: () => Promise<Workspace[]>, { ttlMs = 5000, discover = discoverDevServers, now = Date.now }: { ttlMs?: number; discover?: typeof discoverDevServers; now?: () => number } = {}) {
  let last: { at: number; value: Promise<Discovery> } | null = null;
  return () => {
    if (!last || now() - last.at >= ttlMs) {
      const value = listWorkspaces().then((workspaces) => discover(workspaces)).catch(() => ({ status: "unavailable" as const, servers: [] as DiscoveredServer[] }));
      // A scan in progress is shared however long it takes; its result is fresh from when it finishes.
      const entry = { at: Number.POSITIVE_INFINITY, value };
      last = entry;
      void value.then(() => { entry.at = now(); });
    }
    return last.value;
  };
}

type Reach = ServerUrl["kind"];
// Any of these means something stands between the viewer and this gateway, so where they are is unknown.
const proxied = (headers: IncomingHttpHeaders) => Object.keys(headers).some((name) => name === "forwarded" || name === "x-real-ip" || name === "via" || /^(x-forwarded-|cf-|tailscale-)/i.test(name));
function tailnetAddress(address: string) {
  if (isIP(address) === 4) { const [a, b] = address.split(".").map(Number); return a === 100 && b >= 64 && b <= 127; }
  return /^fd7a:115c:a1e0:/i.test(address);
}
const privateAddress = (address: string) => {
  if (isIP(address) === 4) { const [a, b] = address.split(".").map(Number); return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254); }
  return /^(f[cd]|fe[89ab])/i.test(address);
};
const LOOPBACK_HOST = /^(localhost|[a-z0-9-]+(\.[a-z0-9-]+)*\.localhost|127(\.\d{1,3}){3}|\[::1\])(:\d+)?$/i;

/**
 * Which addresses the person asking can already reach, judged by how their request arrived: on the
 * gateway's own tailnet listener (only `tailscale serve` reaches it), Tailscale; at the machine itself,
 * everything; straight from the tailnet or the LAN, that network; through any proxy or tunnel, or from
 * anywhere else, only the port (no address of this machine's networks). Headers never widen it.
 */
export function viewerReach(req: { headers: IncomingHttpHeaders; socket: { remoteAddress?: string } }, { tailnet = false } = {}): Set<Reach> {
  // First: Serve itself adds forwarding and identity headers, and it replaces any a client sent (exposure.mts).
  if (tailnet) return new Set(["localhost", "tailscale"]);
  if (proxied(req.headers)) return new Set(["localhost"]);
  const address = String(req.socket.remoteAddress ?? "").replace(/^::ffff:/i, "");
  // At the machine, the browser asks for localhost; a loopback connection for another name is a local proxy.
  if (address === "::1" || address.startsWith("127.")) return LOOPBACK_HOST.test(String(req.headers.host ?? "")) ? new Set(["localhost", "lan", "tailscale"]) : new Set(["localhost"]);
  if (tailnetAddress(address)) return new Set(["localhost", "tailscale"]);
  if (privateAddress(address)) return new Set(["localhost", "lan"]);
  return new Set(["localhost"]);
}

/** The discovery as one viewer may see it: addresses on networks they don't reach are left out. */
export function forViewer(discovery: Discovery, reach: Set<Reach>): Discovery {
  return { ...discovery, servers: discovery.servers.map((server) => ({ ...server, urls: server.urls.filter((url) => reach.has(url.kind)) })) };
}
