// Message-scoped client for immutable workspace-file snapshots: POST/DELETE /api/file-snapshots.
//
// Each snapshot is keyed by `(workspaceRoot, threadId, itemId, path)` so an older message keeps the
// bytes it originally showed while a newer message linking the same path gets the revised file.
// Library and file browser callers have no `itemId` and stay on live signed files.

export type WorkspaceSnapshot = {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  sha256: string;
  url: string;
};

export type WorkspaceSnapshotResult =
  | { kind: "ready"; snapshot: WorkspaceSnapshot }
  | { kind: "missing" }
  | { kind: "unavailable" }
  | { kind: "unsupported" };

const cache = new Map<string, WorkspaceSnapshotResult>();
const inflight = new Map<string, Promise<WorkspaceSnapshotResult>>();

const cacheKey = (workspaceRoot: string, threadId: string, itemId: string, filePath: string) =>
  `${workspaceRoot}\0${threadId}\0${itemId}\0${filePath}`;

export function resetFileSnapshots(): void {
  cache.clear();
  inflight.clear();
}

export async function workspaceFileSnapshot(
  workspaceRoot: string,
  threadId: string,
  itemId: string,
  filePath: string,
): Promise<WorkspaceSnapshotResult> {
  if (!workspaceRoot || !threadId || !itemId || !filePath) return { kind: "unsupported" };
  const key = cacheKey(workspaceRoot, threadId, itemId, filePath);
  const hit = cache.get(key);
  if (hit) return hit;
  const existing = inflight.get(key);
  if (existing) return existing;

  const work = (async (): Promise<WorkspaceSnapshotResult> => {
    let response: Response;
    try {
      response = await fetch("/api/file-snapshots", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceRoot, threadId, itemId, path: filePath }),
      });
    } catch {
      return { kind: "unsupported" };
    }
    if (response.status === 200) {
      const data = await response.json().catch(() => null) as { snapshot?: WorkspaceSnapshot } | null;
      const snapshot = data?.snapshot;
      if (snapshot && typeof snapshot.url === "string" && snapshot.url.startsWith("/api/file-snapshots/")) {
        const result: WorkspaceSnapshotResult = { kind: "ready", snapshot };
        cache.set(key, result);
        return result;
      }
      return { kind: "unsupported" };
    }
    if (response.status === 410) {
      const result: WorkspaceSnapshotResult = { kind: "unavailable" };
      cache.set(key, result);
      return result;
    }
    if (response.status === 404) {
      // Distinguish a missing workspace file from an older gateway that does not serve /api/file-snapshots.
      const data = await response.json().catch(() => null) as { error?: string } | null;
      if (data?.error === "not found") return { kind: "unsupported" };
      const result: WorkspaceSnapshotResult = { kind: "missing" };
      cache.set(key, result);
      return result;
    }
    if (response.status === 405 || response.status === 501) return { kind: "unsupported" };
    return { kind: "unsupported" };
  })().finally(() => inflight.delete(key));

  inflight.set(key, work);
  return work;
}

/** Delete all server-side snapshots for a conversation and clear them from the client cache. */
export async function deleteThreadSnapshots(threadId: string): Promise<void> {
  if (!threadId || threadId.startsWith("environment:")) return;
  const marker = `\0${threadId}\0`;
  for (const key of cache.keys()) if (key.includes(marker)) cache.delete(key);
  try {
    await fetch(`/api/file-snapshots?threadId=${encodeURIComponent(threadId)}`, { method: "DELETE" });
  } catch { /* best-effort cleanup */ }
}
