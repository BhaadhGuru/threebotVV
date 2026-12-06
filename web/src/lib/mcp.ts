// T3 Code's MCP servers through the gateway (/api/mcp, docs/mcp.md). A secret only ever comes back as
// `{ stored }`; the app sends a new one as `{ secret }` and `{ stored: true }` to keep it.
import type { Bot, TurnItem } from "./types";

export type McpValue = string | { stored: boolean };
export type McpValueInput = string | { secret: string } | { stored: true };
export type McpServer = {
  enabled: boolean;
  command?: string; args?: string[]; env?: Record<string, McpValue>;
  url?: string; headers?: Record<string, McpValue>; oauth?: { clientId: string; clientSecret?: McpValue };
};
export type McpServerInput = {
  enabled?: boolean;
  command?: string; args?: string[]; env?: Record<string, McpValueInput>;
  url?: string; headers?: Record<string, McpValueInput>; oauth?: { clientId: string; clientSecret?: McpValueInput };
};
export type McpList = {
  supported: boolean;
  servers: Record<string, McpServer>;
  projects: Record<string, Record<string, McpServer>>;
  gateway?: { supported: boolean; servers: Array<{ name: string; signedIn?: boolean; signInRequired?: boolean; [key: string]: unknown }> } | null;
};
export type McpEffective = { name: string; enabled: boolean };
export type McpSyncResult = { results: Array<{ environmentId: string; label: string; synced: string[]; needsSecrets: string[]; error?: string }> };
/** A staged handshake before saving. `auth-required` is reachable but needs its sign-in, not a failure. */
export type McpVerify = {
  supported: boolean; skipped: boolean; status: "ok" | "auth-required" | "skipped";
  transport: "stdio" | "http" | "none"; toolCount: number; protocolVersion?: string; withheld?: string[]; message?: string;
};

async function req<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, { ...init, headers: init.body ? { "content-type": "application/json" } : undefined });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  if (init.method === "PUT" || init.method === "DELETE") changed();
  return body as T;
}

// Every mounted list and sign-in card re-reads after a change made anywhere in the app.
const listeners = new Set<() => void>();
export function onMcpChange(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
/** Also called for the gateway's `mcp` event, so a change on another device shows here too. */
export const notifyMcpChange = () => listeners.forEach((listener) => listener());
const changed = notifyMcpChange;
const name = (value: string) => encodeURIComponent(value);
const envQuery = (environmentId?: string) => (environmentId && environmentId !== "local" ? `?environmentId=${encodeURIComponent(environmentId)}` : "");
export const mcpApi = {
  list: (environmentId?: string) => req<McpList>(`/api/mcp${envQuery(environmentId)}`),
  save: (server: string, input: McpServerInput, environmentId?: string) => req<{ servers: Record<string, McpServer> }>(`/api/mcp/servers/${name(server)}${envQuery(environmentId)}`, { method: "PUT", body: JSON.stringify(input) }),
  /** Initialize + tools/list against the edited copy; nothing is saved. */
  verify: (server: string, input: McpServerInput, projectId?: string, environmentId?: string) => req<McpVerify>(`/api/mcp/verify${envQuery(environmentId)}`, { method: "POST", body: JSON.stringify({ name: server, ...(projectId ? { projectId } : {}), input }) }),
  remove: (server: string, environmentId?: string) => req<{ servers: Record<string, McpServer> }>(`/api/mcp/servers/${name(server)}${envQuery(environmentId)}`, { method: "DELETE" }),
  saveForBot: (projectId: string, server: string, input: McpServerInput, environmentId?: string) => req<{ servers: Record<string, McpServer> }>(`/api/mcp/projects/${name(projectId)}/servers/${name(server)}${envQuery(environmentId)}`, { method: "PUT", body: JSON.stringify(input) }),
  inherit: (projectId: string, server: string, environmentId?: string) => req<{ servers: Record<string, McpServer> }>(`/api/mcp/projects/${name(projectId)}/servers/${name(server)}${envQuery(environmentId)}`, { method: "DELETE" }),
  /** What T3 gives the Bot's sessions (`tools.list`); null on a T3 Code that can't say. */
  effective: (projectId: string, environmentId?: string) => req<{ servers: McpEffective[] | null }>(`/api/mcp/projects/${name(projectId)}/effective${envQuery(environmentId)}`),
  /** Another machine's servers: direct + writable when paired, else read-only through T3's link. */
  machine: (environmentId: string) => req<{ supported: boolean; writable?: boolean; servers: Record<string, McpServer>; gateway?: McpList["gateway"] }>(`/api/mcp/machines/${name(environmentId)}`),
  /** Sync global MCP definitions across all online directly paired machines. */
  sync: (input: { names?: string[]; sourceEnvironmentId?: string; targetEnvironmentIds?: string[] } = {}) =>
    req<McpSyncResult>("/api/mcp/sync", { method: "POST", body: JSON.stringify(input) }),
  gateway: (environmentId?: string) => req<{ supported: boolean; servers: Array<{ name: string; signedIn?: boolean; signInRequired?: boolean }> }>(`/api/mcp/gateway${envQuery(environmentId)}`),
  gatewaySignInStart: (server: string, environmentId?: string) => req<{ authorizationUrl: string | null; signedInAt: string | null }>(`/api/mcp/gateway/start${envQuery(environmentId)}`, { method: "POST", body: JSON.stringify({ name: server }) }),
  gatewaySignInComplete: (server: string, callbackUrl: string, environmentId?: string) => req<{ signedInAt: string | null }>(`/api/mcp/gateway/complete${envQuery(environmentId)}`, { method: "POST", body: JSON.stringify({ name: server, callbackUrl }) }),
  gatewaySignOut: (server: string, environmentId?: string) => req<{ signedOut: boolean }>(`/api/mcp/gateway/sign-out${envQuery(environmentId)}`, { method: "POST", body: JSON.stringify({ name: server }) }),
  signInStart: (notice: McpSignInNotice, environmentId?: string) => req<{ authorizationUrl: string | null; signedInAt: string | null }>(`/api/mcp/sign-in/start${envQuery(environmentId)}`, { method: "POST", body: JSON.stringify(signInTarget(notice)) }),
  /** Whether the agent already finished the sign-in on its own page (a browser on the agent's machine). */
  signInCheck: (notice: McpSignInNotice, environmentId?: string) => req<{ signedIn: boolean }>(`/api/mcp/sign-in/check${envQuery(environmentId)}`, { method: "POST", body: JSON.stringify(signInTarget(notice)) }),
  signInComplete: (notice: McpSignInNotice, callbackUrl: string, environmentId?: string) => req<{ signedInAt: string | null }>(`/api/mcp/sign-in/complete${envQuery(environmentId)}`, { method: "POST", body: JSON.stringify({ ...signInTarget(notice), callbackUrl }) }),
};

/**
 * Where T3's Labs MCP Gateway stands on a server: it holds a sign-in, it wants one, or (null) it has
 * nothing to do with the server, which covers a T3 without the gateway and a server that needs no sign-in.
 */
export function gatewaySignIn(list: Pick<McpList, "gateway"> | null | undefined, server: string): "signed-in" | "signed-out" | null {
  if (!list?.gateway?.supported) return null;
  const entry = list.gateway.servers.find((candidate) => candidate.name === server);
  if (!entry) return null;
  if (entry.signedIn === true || (typeof entry.signedInAt === "string" && entry.signedInAt !== "")) return "signed-in";
  return entry.signInRequired === false ? null : "signed-out";
}

/**
 * The Bots with a T3 project on one machine, and that project. `environmentId` undefined is this machine,
 * which T3 names `localId` once it has answered. A Bot's per-project MCP switches live in the T3 of the
 * machine that runs it, so a machine's list only ever names the Bots it hosts.
 */
export function botsOnMachine<B extends Pick<Bot, "projectId" | "environmentId" | "activeEnvironmentId" | "placements">>(bots: B[], environmentId: string | undefined, localId?: string | null): { bot: B; projectId: string }[] {
  return bots.flatMap((bot) => {
    const active = bot.activeEnvironmentId ?? bot.environmentId;
    const activeHere = !active || active === "local" || active === localId;
    const placement = environmentId ? bot.placements?.[environmentId] : bot.placements?.local ?? (localId ? bot.placements?.[localId] : undefined);
    const projectId = placement?.projectId ?? ((environmentId ? active === environmentId : activeHere) ? bot.projectId : null);
    return projectId ? [{ bot, projectId }] : [];
  });
}

/** What a row shows for a server: its command line or URL, never a secret. */
export function serverSummary(server: McpServer) {
  return server.command !== undefined ? [server.command, ...(server.args ?? [])].join(" ") : server.url ?? "";
}

/** A server sent back as it is, its secrets kept, with `enabled` changed (a Bot's own server has no switch-only entry). */
export function asInput(server: McpServer, enabled = server.enabled): McpServerInput {
  const keep = (values: Record<string, McpValue> = {}) => Object.fromEntries(Object.entries(values).flatMap(([key, value]): [string, McpValueInput][] =>
    typeof value === "string" ? [[key, value]] : value.stored ? [[key, { stored: true }]] : []));
  if (server.command !== undefined) return { enabled, command: server.command, args: server.args ?? [], env: keep(server.env) };
  return { enabled, url: server.url, headers: keep(server.headers),
    ...(server.oauth ? { oauth: { clientId: server.oauth.clientId, ...(typeof server.oauth.clientSecret === "object" && server.oauth.clientSecret.stored ? { clientSecret: { stored: true } as const } : {}) } } : {}) };
}

/** A server copied from another machine: its definition, with every secret left for the user to enter here. */
export function withoutSecrets(server: McpServer): McpServer {
  const blank = (values?: Record<string, McpValue>) => values && Object.fromEntries(Object.entries(values).map(([key, value]) => [key, typeof value === "string" ? value : { stored: false }]));
  return { ...server, env: blank(server.env), headers: blank(server.headers),
    ...(server.oauth ? { oauth: { clientId: server.oauth.clientId, ...(server.oauth.clientSecret !== undefined ? { clientSecret: { stored: false } } : {}) } } : {}) };
}

/** T3's notice that an agent session needs a server signed in (Claude, Codex): `system_notice` with `mcpSignIn`. */
export type McpSignInNotice = { threadId: string; providerThreadId: string; server: string; at: string; itemId: string };
const signInTarget = ({ threadId, providerThreadId, server }: McpSignInNotice) => ({ threadId, providerThreadId, server });

/** The latest sign-in notice per server in a thread, skipping ones signed in since. */
export function signInNotices(items: TurnItem[]): McpSignInNotice[] {
  const latest = new Map<string, McpSignInNotice>();
  for (const item of items) {
    const server = item.type === "system_notice" ? item.mcpSignIn?.server : undefined;
    if (typeof server !== "string" || !server || typeof item.providerThreadId !== "string") continue;
    const at = item.startedAt ?? item.updatedAt;
    const previous = latest.get(server);
    if (!previous || previous.at < at) latest.set(server, { threadId: item.threadId, providerThreadId: item.providerThreadId, server, at, itemId: item.id });
  }
  return [...latest.values()].filter((notice) => !signedInSince(notice));
}

// Signed in after a notice: kept on this device (as the notice's own time, so clocks don't matter) so a done notice
// doesn't ask again. T3 raises a new, later notice if it needs one.
const SIGNED_IN = "threebot.mcpSignedIn";
function signedInMap(): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(SIGNED_IN) ?? "{}") ?? {}; } catch { return {}; }
}
const signInKey = (notice: McpSignInNotice) => `${notice.threadId}\n${notice.server}`;
export function signedInSince(notice: McpSignInNotice) {
  const at = signedInMap()[signInKey(notice)];
  return typeof at === "string" && at >= notice.at;
}
export function markSignedIn(notice: McpSignInNotice) {
  try { localStorage.setItem(SIGNED_IN, JSON.stringify({ ...signedInMap(), [signInKey(notice)]: notice.at })); } catch { /* private mode: it asks again */ }
  changed();
}
