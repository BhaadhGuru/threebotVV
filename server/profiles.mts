import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile, rename, stat, unlink } from "node:fs/promises";
import { get, type IncomingMessage } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { withFileLock } from "./file-lock.mts";
import { T3Client } from "./t3rpc.mts";

type ProfileIdentity = {
  id: string; name: string; port: number; color?: ProfileColor; avatar?: ProfileAvatar; archived?: boolean;
};
export type Profile = ProfileIdentity & (
  | { mode: "shared"; t3Url?: never; environmentId?: never; t3SecretsDir?: never }
  | { mode?: "independent"; t3Url: string; environmentId: string; t3SecretsDir?: string }
);
const ID = /^[a-z][a-z0-9-]{0,31}$/;
export const PROFILE_COLORS = ["slate", "blue", "green", "purple", "rose", "amber"] as const;
type ProfileColor = typeof PROFILE_COLORS[number];
const PROFILE_AVATARS = ["initials", "person", "work", "book", "code", "star"] as const;
type ProfileAvatar = typeof PROFILE_AVATARS[number];
function profileStyle(value: { name?: unknown; color?: unknown; avatar?: unknown }) {
  if (typeof value.name !== "string" || !value.name.trim() || value.name.trim().length > 40) throw new Error("Profile names must be 1–40 characters");
  if (value.color !== undefined && !PROFILE_COLORS.includes(value.color as ProfileColor)) throw new Error("Choose a profile color");
  if (value.avatar !== undefined && !PROFILE_AVATARS.includes(value.avatar as ProfileAvatar)) throw new Error("Choose a profile avatar");
  return { name: value.name.trim(), color: (value.color ?? "slate") as ProfileColor, avatar: (value.avatar ?? "initials") as ProfileAvatar };
}

const primary = { id: "personal", name: "Personal" };
const profileFile = (home: string) => path.join(home, "profiles.json");
const personalFile = (home: string) => path.join(home, "personal-profile.json");
export function personalProfile(home: string) {
  const file = personalFile(home);
  return existsSync(file) ? { ...primary, ...profileStyle(JSON.parse(readFileSync(file, "utf8"))) } : primary;
}
const profileHome = (home: string, id: string) => path.join(home, "profiles", id);
export const profileBotsRoot = (home: string, id: string) => path.join(profileHome(home, id), "bots");
const profileHost = (id: string) => `${id}.threebot.localhost`;
export const profileUrl = (p: { id: string; port: number }) => `http://${p.id === primary.id ? "127.0.0.1" : profileHost(p.id)}:${p.port}`;

export function normalizeT3Url(input: string) {
  const url = new URL(input);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("T3 URL must be an HTTP origin, such as http://127.0.0.1:4773");
  }
  return url.origin;
}

export function readProfiles(home: string, primaryPort: number): Profile[] {
  const file = profileFile(home);
  if (!existsSync(file)) return [];
  const value: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(value)) throw new Error("profiles.json must contain an array");
  const ids = new Set([primary.id]);
  const ports = new Set([primaryPort]);
  const t3Urls = new Set<string>();
  const environments = new Set<string>();
  for (const profile of value as Profile[]) {
    if (!profile || typeof profile.id !== "string" || !ID.test(profile.id) || ids.has(profile.id)) throw new Error("Invalid or duplicate profile ID");
    profileStyle(profile);
    if (profile.archived !== undefined && typeof profile.archived !== "boolean") throw new Error("Invalid archived flag");
    if (!Number.isInteger(profile.port) || profile.port < 1024 || profile.port > 65535 || ports.has(profile.port)) throw new Error("Each profile needs its own port between 1024 and 65535");
    ids.add(profile.id);
    ports.add(profile.port);
    if (profile.mode === "shared") {
      if (profile.t3Url !== undefined || profile.environmentId !== undefined || profile.t3SecretsDir !== undefined) throw new Error("Shared profiles use the default T3 Code connection");
      continue;
    }
    if (profile.mode !== undefined && profile.mode !== "independent") throw new Error("Invalid profile connection mode");
    if (typeof profile.t3Url !== "string") throw new Error("Each independent profile needs a T3 URL");
    profile.t3Url = normalizeT3Url(profile.t3Url);
    if (typeof profile.environmentId !== "string" || !profile.environmentId || environments.has(profile.environmentId) || t3Urls.has(profile.t3Url)) throw new Error("Each independent profile needs its own T3 Code environment");
    if (profile.t3SecretsDir !== undefined && (typeof profile.t3SecretsDir !== "string" || !path.isAbsolute(profile.t3SecretsDir))) throw new Error("T3 secrets directory must be an absolute path");
    t3Urls.add(profile.t3Url);
    environments.add(profile.environmentId);
  }
  return value as Profile[];
}

async function readEnvironment(url: string, signal = AbortSignal.timeout(3000)) {
  const response = await fetch(`${url}/.well-known/t3/environment`, { signal, redirect: "error" });
  if (!response.ok) throw new Error(`T3 Code at ${url} returned HTTP ${response.status}`);
  const descriptor = await response.json();
  if (typeof descriptor?.environmentId !== "string" || !descriptor.environmentId) throw new Error(`T3 Code at ${url} did not give an environment ID`);
  return descriptor;
}

async function environmentDescriptor(url: string, signal?: AbortSignal) {
  const descriptor = await readEnvironment(url, signal);
  return {
    id: descriptor.environmentId as string,
    label: typeof descriptor.label === "string" ? descriptor.label.slice(0, 120) : null,
    version: typeof descriptor.serverVersion === "string" ? descriptor.serverVersion.slice(0, 80) : null,
  };
}

export function createProfileT3Guard(url: string, expected: string) {
  if (!expected) throw new Error("Missing T3 Code environment identity for this profile");
  let pending: Promise<Awaited<ReturnType<typeof readEnvironment>>> | undefined;
  return () => {
    // Coalesce only overlapping reads; a finished check cannot authorize a later connection.
    pending ??= readEnvironment(url)
      .catch(() => { throw Object.assign(new Error("This profile's T3 Code environment is unavailable"), { status: 503 }); })
      .then(descriptor => {
        if (descriptor.environmentId !== expected) throw Object.assign(new Error("This address now points to a different T3 Code environment"), { status: 409 });
        return descriptor;
      })
      .finally(() => { pending = undefined; });
    return pending;
  };
}
const environmentId = async (url: string) => (await environmentDescriptor(url)).id;

type ProfileConnection = {
  url: string; label?: string | null; version?: string | null;
  status: "connected" | "offline" | "different-environment" | "token-required" | "unchecked" | "archived";
  gateway?: "available" | "unavailable" | "archived";
};

async function inspectProfileConnection(url: string, token: string, expected?: string): Promise<ProfileConnection> {
  const signal = AbortSignal.timeout(2000);
  let descriptor;
  try { descriptor = await environmentDescriptor(url, signal); }
  catch { return { url, status: "offline" }; }
  const info = { url, label: descriptor.label, version: descriptor.version };
  // The credential stays with its original T3 environment even if the configured address is reused.
  if (expected && descriptor.id !== expected) return { ...info, status: "different-environment" };
  if (!token) return { ...info, status: "token-required" };
  try {
    const response = await fetch(`${url}/api/auth/session`, {
      signal, redirect: "error", headers: { authorization: `Bearer ${token}`, accept: "application/json" },
    });
    if (response.status === 401 || response.status === 403) return { ...info, status: "token-required" };
    if (response.ok) {
      const session = await response.json();
      if (typeof session?.authenticated === "boolean") {
        return { ...info, status: session.authenticated ? "connected" : "token-required" };
      }
    }
  } catch { /* Older or unreachable auth endpoints leave the descriptor independently verified. */ }
  return { ...info, status: "unchecked" };
}

const profileTokenFile = (home: string, id: string) => path.join(profileHome(home, id), "t3-token");
export async function profileConnections({
  home, profiles, current, t3Url, token,
}: { home: string; profiles: Profile[]; current: string; t3Url: string; token: string }) {
  const own = profiles.find(profile => profile.id === current);
  const targets = current === primary.id
    ? [{ id: current, t3Url }, ...profiles.map(profile => profile.mode === "shared" ? { ...profile, t3Url } : profile)]
    : [{ id: current, t3Url, environmentId: own?.environmentId }];
  const results = await Promise.all(targets.map(async (target: { id: string; t3Url: string; environmentId?: string; archived?: boolean; port?: number; mode?: Profile["mode"] }): Promise<[string, ProfileConnection]> => {
    const url = normalizeT3Url(target.t3Url);
    if (target.archived) return [target.id, { url, status: "archived", gateway: "archived" }];
    const credential = target.id === current || target.mode === "shared" ? token : await readFile(profileTokenFile(home, target.id), "utf8").then(text => text.trim()).catch(() => "");
    const [connection, available] = await Promise.all([
      inspectProfileConnection(url, credential, target.environmentId),
      target.id === current || (target.port !== undefined && profileGatewayAvailable({ id: target.id, port: target.port })),
    ]);
    return [target.id, { ...connection, gateway: available ? "available" : "unavailable" }];
  }));
  return Object.fromEntries(results);
}

function profileGatewayAvailable(profile: { id: string; port: number }) {
  return new Promise<boolean>(resolve => {
    // Keep the probe on IPv4 loopback and preserve the profile's Host, even where *.localhost
    // only resolves in the browser. The worker's identity distinguishes it from a port collision.
    const req = get({ hostname: "127.0.0.1", port: profile.port, path: "/api/health",
      headers: { host: new URL(profileUrl(profile)).host }, signal: AbortSignal.timeout(700),
    }, res => {
      if (res.statusCode !== 200) { res.resume(); resolve(false); return; }
      let body = "";
      res.setEncoding("utf8");
      res.on("data", chunk => {
        body += chunk;
        if (body.length > 4096) { resolve(false); res.destroy(); }
      });
      res.once("end", () => {
        try {
          const health = JSON.parse(body);
          resolve(health?.ok === true && health.profile === profile.id);
        } catch { resolve(false); }
      });
      res.once("error", () => resolve(false));
    });
    req.once("error", () => resolve(false));
  });
}

export async function renewProfileToken(home: string, primaryPort: number, id: string, input: unknown) {
  if (typeof input !== "string" || !input.trim() || /\s/.test(input.trim())) throw new Error("Enter one T3 Code access token");
  const token = input.trim();
  const profile = readProfiles(home, primaryPort).find(p => p.id === id && !p.archived);
  if (!profile || profile.mode === "shared") throw new Error("Choose an active profile with an independent T3 Code connection");
  const connection = await inspectProfileConnection(profile.t3Url, token, profile.environmentId);
  if (connection.status === "different-environment") throw new Error("This address now points to a different T3 Code environment");
  if (connection.status === "offline") throw new Error("Start this profile's T3 Code environment first");
  if (connection.status !== "connected") throw new Error("T3 Code could not verify this access token");
  await updateProfiles(home, primaryPort, async profiles => {
    const latest = profiles.find(p => p.id === id && !p.archived);
    if (!latest || latest.t3Url !== profile.t3Url || latest.environmentId !== profile.environmentId) throw new Error("The profile connection changed. Try again");
    const file = profileTokenFile(home, id);
    const temporary = file + `.${process.pid}.tmp`;
    try {
      await writeFile(temporary, token + "\n", { flag: "wx", mode: 0o600 });
      await rename(temporary, file);
    } finally { await unlink(temporary).catch(() => {}); }
  });
}

export async function addProfile({ home, primaryPort, primaryT3Url, id, name, port, t3Url, token, t3SecretsDir, color, avatar }: {
  home: string; primaryPort: number; primaryT3Url: string; id: string; name: string; port: number; t3Url: string; token: string; t3SecretsDir?: string; color?: unknown; avatar?: unknown;
}) {
  if (!ID.test(id) || id === primary.id) throw new Error("Choose a profile ID such as work. Personal is the existing profile");
  const style = profileStyle({ name, color, avatar });
  if (!token || /\s/.test(token)) throw new Error("Enter one T3 Code access token");
  t3Url = normalizeT3Url(t3Url);
  if (t3SecretsDir !== undefined && !path.isAbsolute(t3SecretsDir)) throw new Error("T3 secrets directory must be an absolute path");
  const existing = readProfiles(home, primaryPort);
  if (existing.some(p => p.id === id)) throw new Error(`Profile ${id} already exists`);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || primaryPort === port || existing.some(p => p.port === port)) throw new Error("Choose an unused profile port between 1024 and 65535");
  const [personalEnvironment, targetEnvironment] = await Promise.all([environmentId(normalizeT3Url(primaryT3Url)), environmentId(t3Url)]);
  if (targetEnvironment === personalEnvironment || existing.some(p => p.environmentId === targetEnvironment || p.t3Url === t3Url)) throw new Error("Choose a different T3 Code environment for this profile");
  const client = new T3Client({ baseUrl: t3Url, token, clientLabel: "threebot profile setup", beforeRequest: createProfileT3Guard(t3Url, targetEnvironment) });
  try { await client.connect(); }
  catch { throw new Error("Could not sign in to the T3 Code environment. Check its URL and token"); }
  finally { client.close(); }

  return updateProfiles(home, primaryPort, async (latest, save) => {
    if (latest.some(p => p.id === id || p.port === port || p.environmentId === targetEnvironment || p.t3Url === t3Url)) throw new Error("That profile ID, port, or T3 environment is already in use");
    const dir = profileHome(home, id);
    const tokenFile = path.join(dir, "t3-token");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(tokenFile, token + "\n", { flag: "wx", mode: 0o600 });
    const profile: Profile = { id, ...style, port, t3Url, environmentId: targetEnvironment, ...(t3SecretsDir ? { t3SecretsDir } : {}) };
    try { await save([...latest, profile]); }
    catch (error) { await unlink(tokenFile).catch(() => {}); throw error; }
    return profile;
  });
}

async function isStaleLock(lockPath: string): Promise<boolean> {
  try {
    const [raw, info] = await Promise.all([readFile(lockPath, "utf8"), stat(lockPath)]);
    try {
      const parsed = JSON.parse(raw) as { pid?: unknown };
      if (typeof parsed?.pid === "number" && Number.isInteger(parsed.pid) && parsed.pid > 0) {
        try {
          process.kill(parsed.pid, 0);
          return false;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === "ESRCH") return true;
          if (code === "EPERM") return false;
        }
      }
    } catch { /* Legacy empty or truncated lock falls back to mtime age. */ }
    return Date.now() - info.mtimeMs > 30_000;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    return false;
  }
}

async function updateProfiles<T>(home: string, port: number, update: (current: Profile[], save: (profiles: Profile[]) => Promise<void>) => Promise<T>) {
  return withFileLock(profileFile(home), async () => {
    const lock = profileFile(home) + ".lock";
    const temp = profileFile(home) + `.${process.pid}.tmp`;
    await mkdir(home, { recursive: true, mode: 0o700 });
    const lockBody = () => JSON.stringify({ pid: process.pid, createdAt: Date.now() }) + "\n";
    try { await writeFile(lock, lockBody(), { flag: "wx", mode: 0o600 }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (!(await isStaleLock(lock))) throw new Error("Another profile change is being saved. Try again");
      await unlink(lock).catch(() => {});
      try { await writeFile(lock, lockBody(), { flag: "wx", mode: 0o600 }); }
      catch (retryError) {
        if ((retryError as NodeJS.ErrnoException).code === "EEXIST") throw new Error("Another profile change is being saved. Try again");
        throw retryError;
      }
    }
    try {
      return await update(readProfiles(home, port), async profiles => {
        await writeFile(temp, JSON.stringify(profiles, null, 2) + "\n", { flag: "wx", mode: 0o600 });
        await rename(temp, profileFile(home));
      });
    } finally {
      await unlink(temp).catch(() => {});
      await unlink(lock).catch(() => {});
    }
  });
}

export function editProfile(home: string, port: number, id: string, patch: { name?: unknown; color?: unknown; avatar?: unknown; archived?: boolean }) {
  return updateProfiles(home, port, async (profiles, save) => {
    if (id === primary.id) {
      if (patch.archived !== undefined) throw new Error("The default profile stays available");
      const current = personalProfile(home);
      const style = profileStyle({ name: patch.name ?? current.name, color: patch.color ?? ("color" in current ? current.color : undefined), avatar: patch.avatar ?? ("avatar" in current ? current.avatar : undefined) });
      const file = personalFile(home);
      const temp = `${file}.${process.pid}.tmp`;
      try {
        await writeFile(temp, JSON.stringify(style) + "\n", { flag: "wx", mode: 0o600 });
        await rename(temp, file);
      } finally { await unlink(temp).catch(() => {}); }
      return;
    }
    const profile = profiles.find(p => p.id === id);
    if (!profile) throw new Error("Choose an additional profile to edit");
    const updated = { ...profile, ...profileStyle({ name: patch.name ?? profile.name, color: patch.color ?? profile.color, avatar: patch.avatar ?? profile.avatar }),
      ...(patch.archived === undefined ? {} : { archived: patch.archived }) };
    await save(profiles.map(p => p.id === id ? updated : p));
    return updated;
  });
}

async function pickProfilePort(primaryPort: number, avoidPorts: Set<number>): Promise<number> {
  const canBind = (port: number) => new Promise<boolean>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE" || error.code === "EACCES") resolve(false);
      else reject(error);
    });
    probe.listen(port, "127.0.0.1", () => {
      probe.close(error => error ? reject(error) : resolve(true));
    });
  });
  let candidate = primaryPort + 1;
  for (let tried = 0; tried < 200; tried++, candidate++) {
    if (candidate > 65535) candidate = 3781;
    if (avoidPorts.has(candidate)) continue;
    if (await canBind(candidate)) return candidate;
  }
  return new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const port = (probe.address() as AddressInfo).port;
      probe.close(error => error ? reject(error) : resolve(port));
    });
  });
}

export async function addLocalProfile({ home, primaryPort, primaryT3Url, name, color, avatar, t3Url, token, t3SecretsDir, mode }: {
  home: string; primaryPort: number; primaryT3Url: string; name: unknown; color: unknown; avatar: unknown;
  t3Url: unknown; token: unknown; t3SecretsDir?: unknown; mode?: unknown;
}) {
  const style = profileStyle({ name, color, avatar });
  if (mode !== undefined && mode !== "shared" && mode !== "independent") throw new Error("Choose a T3 Code connection mode");
  // Older clients select an independent environment by supplying credentials.
  const shared = mode === "shared" || (mode === undefined && t3Url === undefined && token === undefined);
  let connection: { t3Url: string; token: string; t3SecretsDir?: string } | undefined;
  if (shared) {
    if (t3Url !== undefined || token !== undefined || t3SecretsDir !== undefined) throw new Error("Shared profiles use the default T3 Code connection");
  } else {
    if (typeof token !== "string" || typeof t3Url !== "string") throw new Error("Enter a T3 Code URL and access token");
    if (t3SecretsDir != null && typeof t3SecretsDir !== "string") throw new Error("T3 secrets directory must be an absolute path");
    const url = new URL(normalizeT3Url(t3Url.trim()));
    if (url.hostname !== "127.0.0.1") throw new Error("Enter a local T3 Code URL using 127.0.0.1");
    connection = { t3Url: url.origin, token: token.trim(), ...(t3SecretsDir?.trim() ? { t3SecretsDir: t3SecretsDir.trim() } : {}) };
  }
  const existing = readProfiles(home, primaryPort);
  const base = style.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24).replace(/-+$/, "");
  const prefix = /^[a-z]/.test(base) && base !== primary.id ? base : "profile";
  let id = prefix;
  for (let n = 2; existing.some(p => p.id === id) || existsSync(profileHome(home, id)); n++) id = `${prefix}-${n}`;
  const avoidPorts = new Set<number>([primaryPort, ...existing.map(p => p.port)]);
  for (const rawUrl of [primaryT3Url, connection?.t3Url]) {
    if (!rawUrl) continue;
    try {
      const parsedPort = Number(new URL(rawUrl).port);
      if (Number.isInteger(parsedPort) && parsedPort > 0) avoidPorts.add(parsedPort);
    } catch { /* ignore */ }
  }
  const port = await pickProfilePort(primaryPort, avoidPorts);
  if (connection) return addProfile({ home, primaryPort, primaryT3Url, id, ...style, port, ...connection });
  return updateProfiles(home, primaryPort, async (latest, save) => {
    if (latest.some(p => p.id === id || p.port === port)) throw new Error("That profile ID or port is already in use");
    const profile: Profile = { id, ...style, port, mode: "shared" };
    await save([...latest, profile]);
    return profile;
  });
}


export function isLocalProfileRequest(req: IncomingMessage, id: string, port: number, { allowLoopbackHost = false }: { allowLoopbackHost?: boolean } = {}) {
  const host = req.headers.host;
  const address = req.socket.remoteAddress;
  const loopbackHosts = [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`];
  return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(address ?? "")
    && !["forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "cf-ray", "tailscale-user-login"].some(key => key in req.headers)
    && (id === primary.id
      ? loopbackHosts.includes(host ?? "")
      : host === `${profileHost(id)}:${port}` || (allowLoopbackHost && loopbackHosts.includes(host ?? "")));
}

export function profileDirectory(profiles: Profile[], rootPort: number, current: string, home?: string) {
  return {
    current,
    entries: [{ ...(home ? personalProfile(home) : primary), port: rootPort }, ...profiles].map((p: Pick<Profile, "id" | "name" | "port" | "color" | "avatar" | "archived" | "mode">) => ({ id: p.id, name: p.name, url: profileUrl(p), ...(p.color && p.color !== "slate" ? { color: p.color } : {}), ...(p.avatar && p.avatar !== "initials" ? { avatar: p.avatar } : {}), ...(p.archived ? { archived: true } : {}), ...(p.mode === "shared" ? { mode: "shared" as const } : {}) })),
  };
}

/** Run each extra gateway in its own process, with only its own data and T3 credentials. */
export function startProfileGateways({ home, profiles, primaryPort, primaryT3Url, primaryT3Token, primaryT3SecretsDir, staticDir }: {
  home: string; profiles: Profile[]; primaryPort: number; primaryT3Url: string; primaryT3Token?: string; primaryT3SecretsDir?: string; staticDir: string;
}) {
  type Entry = { profile: Profile; child?: ChildProcess; timer?: ReturnType<typeof setTimeout>; restart?: boolean };
  const running = new Map<string, Entry>();
  const stopping = new Map<string, Promise<void>>();
  let stopped = false;
  const gateway = fileURLToPath(new URL("./gateway.mjs", import.meta.url));
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|HOME|USER|LOGNAME|LANG|LC_.*|TZ|TMP(DIR)?|TEMP|SYSTEMROOT|SYSTEMDRIVE|COMSPEC|USERPROFILE|APPDATA|LOCALAPPDATA|XDG_RUNTIME_DIR|NODE_EXTRA_CA_CERTS|THREEBOT_SANDBOX_.*|THREEBOT_TELEMETRY|DO_NOT_TRACK)$/i.test(key)));
  const wanted = (entry: Entry) => !stopped && running.get(entry.profile.id) === entry;
  function schedule(entry: Entry) {
    if (!wanted(entry)) return;
    entry.timer = setTimeout(() => { entry.timer = undefined; void start(entry); }, 5000);
    entry.timer.unref();
  }
  async function start(entry: Entry) {
    const { profile } = entry;
    try {
      const pendingStop = stopping.get(profile.id);
      if (pendingStop) await pendingStop;
      if (!wanted(entry)) return;
      if (profile.mode !== "shared") {
        // The default server can be offline while this independent profile starts.
        const personal = await environmentId(primaryT3Url).catch(() => null);
        if (!wanted(entry)) return;
        if (profile.t3Url === primaryT3Url || personal === profile.environmentId) throw new Error("The profile and default gateway point to the same T3 environment");
      } else if (!primaryT3Token) throw new Error("The default T3 Code connection is missing its token");
      const dir = profileHome(home, profile.id);
      const t3 = profile.mode === "shared" ? {
        T3_URL: primaryT3Url, T3_TOKEN: primaryT3Token, THREEBOT_PROFILE_MODE: "shared", T3_SECRETS_DIR: primaryT3SecretsDir,
      } : {
        T3_URL: profile.t3Url, T3_TOKEN_FILE: path.join(dir, "t3-token"),
        THREEBOT_PROFILE_ENVIRONMENT: profile.environmentId, T3_SECRETS_DIR: profile.t3SecretsDir ?? path.join(dir, "t3-secrets"),
      };
      const child = spawn(process.execPath, [gateway], { stdio: ["ignore", "inherit", "inherit", "ipc"], env: {
        ...inherited, THREEBOT_HOME: dir, THREEBOT_PROFILE_ROOT: home, THREEBOT_PROFILE_ID: profile.id,
        THREEBOT_PROFILE_ROOT_PORT: String(primaryPort), HOST: "127.0.0.1", PORT: String(profile.port),
        ...t3, STATIC_DIR: staticDir,
        APP_URL: profileUrl(profile), BOT_MCP_URL: `http://127.0.0.1:${profile.port}/mcp/bot`,
      } });
      entry.child = child;
      const onExit = () => {
        if (entry.child !== child) return;
        entry.child = undefined;
        if (!wanted(entry)) return;
        if (entry.restart) {
          entry.restart = false;
          void start(entry);
        } else schedule(entry);
      };
      child.once("exit", onExit);
      child.once("error", error => {
        console.error(`Threebot profile ${profile.id}:`, error.message);
        if (!child.pid) onExit();
      });
    } catch (error) {
      if (!wanted(entry)) return;
      console.error(`Threebot profile ${profile.id}:`, error instanceof Error ? error.message : error);
      schedule(entry);
    }
  }
  function sync(profiles: Profile[]) {
    const active = profiles.filter(p => !p.archived);
    for (const [id, entry] of running) {
      if (active.some(p => p.id === id)) continue;
      running.delete(id);
      clearTimeout(entry.timer);
      const child = entry.child;
      if (child && child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
        const done = new Promise<void>(resolve => {
          const fallback = setTimeout(() => {
            if (child.exitCode === null && child.signalCode === null) child.kill();
          }, 2000);
          fallback.unref();
          child.once("exit", () => {
            clearTimeout(fallback);
            resolve();
          });
        }).finally(() => {
          if (stopping.get(id) === done) stopping.delete(id);
        });
        stopping.set(id, done);
        if (child.connected) child.disconnect();
        else child.kill();
      }
    }
    for (const profile of active) {
      if (running.has(profile.id)) continue;
      const entry: Entry = { profile };
      running.set(profile.id, entry);
      void start(entry);
    }
  }
  sync(profiles);
  function reload(id: string) {
    const entry = running.get(id);
    if (entry?.child) {
      entry.restart = true;
      if (entry.child.connected) entry.child.disconnect();
    } else if (entry?.timer) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
      void start(entry);
    }
  }
  return { sync, reload, stop: () => { stopped = true; sync([]); } };
}
