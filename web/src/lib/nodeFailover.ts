// Multi-node PWA failover: remembers every online Threebot gateway in the mesh (e.g. NAS + Air M5
// over Tailscale) so if the current host goes down, the browser can jump straight to a healthy peer
// while preserving the open Bot/route.
export type KnownNode = {
  url: string;
  label: string;
  environmentId?: string;
  seenAt: string;
};

const STORAGE_KEY = "threebot.cluster.nodes";

function normalizeOrigin(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.origin;
  } catch {
    return null;
  }
}

export function knownNodes(): KnownNode[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((n): n is KnownNode => Boolean(n && typeof n.url === "string")) : [];
  } catch {
    return [];
  }
}

export function rememberNodes(entries: Array<{ url: string; label: string; environmentId?: string }>) {
  const byOrigin = new Map(knownNodes().map((n) => [n.url, n]));
  const now = new Date().toISOString();
  for (const entry of entries) {
    const origin = normalizeOrigin(entry.url);
    if (!origin) continue;
    byOrigin.set(origin, { url: origin, label: entry.label || new URL(origin).hostname, environmentId: entry.environmentId, seenAt: now });
  }
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify([...byOrigin.values()])); } catch { /* private mode */ }
}

/** Probe remembered peer Threebot gateways in parallel and return the first healthy one. */
export async function findOnlinePeerNode(currentOrigin = typeof location !== "undefined" ? location.origin : ""): Promise<KnownNode | null> {
  const candidates = knownNodes().filter((node) => node.url !== currentOrigin);
  if (!candidates.length) return null;
  const checks = await Promise.all(candidates.map(async (node) => {
    try {
      const res = await fetch(`${node.url}/api/health`, { mode: "cors", signal: AbortSignal.timeout(3_000) });
      return res.ok ? node : null;
    } catch {
      return null;
    }
  }));
  return checks.find((n): n is KnownNode => Boolean(n)) ?? null;
}

export function switchToNodeUrl(targetOrigin: string): string {
  const current = typeof location !== "undefined" ? location : null;
  return current ? `${targetOrigin}${current.pathname}${current.search}${current.hash}` : targetOrigin;
}
