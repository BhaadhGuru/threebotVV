// Content-addressed snapshots of workspace files linked inside chat messages.
//
// A Bot's workspace is mutable: the same Markdown link (e.g. `library/report.md`) can be edited
// across turns. Snapshots are therefore keyed by `(workspaceRoot, threadId, itemId, path)`:
// - an older message keeps the immutable bytes it originally froze;
// - a newer message linking the revised file captures a fresh snapshot;
// - Library and the file browser stay on the live file (they never pass an `itemId`).
//
// Blobs are content-addressed by SHA-256 under `root/files/<sha256>` so identical bytes are shared.
// Snapshots can be deleted by thread or workspace, and total stored bytes are bounded by LRU eviction.

import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";

/** The largest single file kept whole. */
export const SNAPSHOT_MAX_BYTES = 100 * 1024 * 1024;
/** Default store-wide budget for stored snapshot blobs before oldest entries are evicted. */
export const SNAPSHOT_MAX_TOTAL_BYTES = 512 * 1024 * 1024;

const SHA256 = /^[a-f0-9]{64}$/;
const SAFE_ID = /^[^\x00-\x1f\x7f]{1,256}$/;

type IndexEntry = {
  sha256: string;
  name: string;
  size: number;
  mimeType: string;
  createdAt: string;
  threadId: string;
  itemId: string;
  workspaceRoot: string;
  path: string;
  /** Evicted for space: the message keeps saying "unavailable" instead of snapshotting today's file. */
  evicted?: true;
};
type Index = { version: 2; entries: Record<string, IndexEntry> };

export type FileSnapshot = { id: string; name: string; size: number; mimeType: string; sha256: string; url: string };
export type SnapshotResult =
  | { kind: "ready"; snapshot: FileSnapshot }
  | { kind: "missing" }
  | { kind: "unavailable" };

const fail = (message: string, status: number) => Object.assign(new Error(message), { status });

const MIME: Record<string, string> = {
  ".avif": "image/avif", ".bmp": "image/bmp", ".gif": "image/gif", ".ico": "image/x-icon",
  ".jpeg": "image/jpeg", ".jpg": "image/jpeg", ".png": "image/png", ".svg": "image/svg+xml",
  ".tif": "image/tiff", ".tiff": "image/tiff", ".webp": "image/webp", ".heic": "image/heic",
  ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".ogv": "video/ogg",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".aac": "audio/aac",
  ".flac": "audio/flac", ".ogg": "audio/ogg", ".oga": "audio/ogg", ".opus": "audio/ogg",
  ".pdf": "application/pdf", ".json": "application/json", ".csv": "text/csv", ".tsv": "text/tab-separated-values",
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8",
  ".md": "text/markdown; charset=utf-8", ".markdown": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8", ".xml": "text/xml; charset=utf-8", ".yaml": "text/yaml; charset=utf-8",
  ".yml": "text/yaml; charset=utf-8", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export function snapshotMimeType(name: string): string {
  return MIME[path.extname(name).toLowerCase()] ?? "application/octet-stream";
}

/** A workspace-relative path as the app sends it: no roots, backslashes, controls or climbing out. */
export function snapshotRelativePath(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 4096) return null;
  if (value.startsWith("/") || /[\\\x00-\x1f\x7f]/.test(value)) return null;
  const parts: string[] = [];
  for (const part of value.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") { if (!parts.length) return null; parts.pop(); }
    else parts.push(part);
  }
  return parts.length ? parts.join("/") : null;
}

export function snapshotScopeId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return SAFE_ID.test(trimmed) ? trimmed : null;
}

const within = (root: string, candidate: string) => candidate === root || candidate.startsWith(root.endsWith(path.sep) ? root : `${root}${path.sep}`);

function validEntry(value: unknown): value is IndexEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.sha256 === "string" && SHA256.test(entry.sha256)
    && typeof entry.name === "string" && entry.name.length > 0
    && Number.isSafeInteger(entry.size) && Number(entry.size) >= 0
    && typeof entry.mimeType === "string"
    && typeof entry.createdAt === "string"
    && typeof entry.threadId === "string" && SAFE_ID.test(entry.threadId)
    && typeof entry.itemId === "string" && SAFE_ID.test(entry.itemId)
    && typeof entry.workspaceRoot === "string" && entry.workspaceRoot.length > 0
    && typeof entry.path === "string" && entry.path.length > 0
    && (entry.evicted === undefined || entry.evicted === true);
}

function validIndex(value: unknown): value is Index {
  if (!value || typeof value !== "object") return false;
  const index = value as Record<string, unknown>;
  if (index.version !== 2 || !index.entries || typeof index.entries !== "object" || Array.isArray(index.entries)) return false;
  return Object.values(index.entries as Record<string, unknown>).every(validEntry);
}

const snapshotUrl = (entry: IndexEntry) => `/api/file-snapshots/${entry.sha256}/${encodeURIComponent(entry.name)}`;
const publicSnapshot = (entry: IndexEntry): FileSnapshot => ({
  id: entry.sha256, name: entry.name, size: entry.size, mimeType: entry.mimeType, sha256: entry.sha256, url: snapshotUrl(entry),
});
const keyFor = (workspaceRoot: string, threadId: string, itemId: string, relative: string) =>
  createHash("sha256").update(workspaceRoot).update("\0").update(threadId).update("\0").update(itemId).update("\0").update(relative).digest("hex");

async function realpathOrNull(file: string): Promise<string | null> {
  try { return await fs.realpath(file); } catch { return null; }
}

/** Retry transient Windows sharing violations on concurrent atomic renames. */
async function atomicRename(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try { await fs.rename(from, to); return; }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (process.platform !== "win32" || attempt >= 5 || !["EPERM", "EACCES", "EBUSY"].includes(code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 20 * (attempt + 1)));
    }
  }
}

/**
 * Message-scoped immutable snapshots, content-addressed under `root/files/<sha256>`.
 * `workspaces` names the local folders the gateway may read; a workspace root outside them is refused.
 */
export function createFileSnapshots({
  root,
  workspaces,
  maxBytes = SNAPSHOT_MAX_BYTES,
  maxTotalBytes = SNAPSHOT_MAX_TOTAL_BYTES,
  log = () => {},
}: {
  root: string;
  workspaces: () => Promise<string[]>;
  maxBytes?: number;
  maxTotalBytes?: number;
  log?: (message: string, error?: unknown) => void;
}) {
  const files = path.join(root, "files");
  const indexFile = path.join(root, "index.json");
  let index: Index | null = null;
  let loading: Promise<Index> | null = null;
  let writes: Promise<unknown> = Promise.resolve();
  /** Concurrent asks for the same message + path share one copy, so two cards cannot race. */
  const pending = new Map<string, Promise<SnapshotResult>>();
  /** Blobs written but not yet in the index: a concurrent prune must not take them. */
  const writing = new Map<string, number>();

  /** One index object for every caller: two cold requests must not each load (and then save) their own. */
  function load(): Promise<Index> {
    if (index) return Promise.resolve(index);
    loading ??= read().then((state) => { index = state; return state; }).finally(() => { loading = null; });
    return loading;
  }

  async function read(): Promise<Index> {
    let index: Index;
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(indexFile, "utf8"));
      if (parsed && typeof parsed === "object" && (parsed as { version?: unknown }).version === 1) {
        // Older path-only v1 index is superseded by message-scoped v2 entries.
        index = { version: 2, entries: {} };
        return index;
      }
      if (!validIndex(parsed)) throw new Error("The snapshot index is not readable");
      index = parsed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        // A damaged index would refuse every snapshot until someone deleted it by hand. Keep it for
        // inspection and start over: messages snapshot again, and orphaned blobs go at the next prune.
        log("file snapshots: the index is unreadable; starting a new one", error);
        await fs.rename(indexFile, `${indexFile}.corrupt-${Date.now()}`).catch(() => {});
        index = { version: 2, entries: {} };
        // The old index's blobs belong to no one now: free their space.
        await pruneUnreferencedBlobs(index);
        return index;
      }
      index = { version: 2, entries: {} };
    }
    return index;
  }

  function save(state: Index): Promise<unknown> {
    // One failed write must not fail every later one: each save starts after the last settles.
    const next = writes.catch(() => {}).then(async () => {
      await fs.mkdir(root, { recursive: true });
      const temporary = `${indexFile}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
      try {
        await fs.writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
        await atomicRename(temporary, indexFile);
      } catch (error) {
        await fs.unlink(temporary).catch(() => {});
        throw error;
      }
    });
    writes = next;
    return next;
  }

  async function pruneUnreferencedBlobs(state: Index): Promise<void> {
    let names: string[];
    try { names = await fs.readdir(files); }
    catch { return; }
    for (const name of names) {
      // Checked per blob, just before it goes: another snapshot may have written or indexed it meanwhile.
      if (!SHA256.test(name) || writing.has(name)) continue;
      if (Object.values(state.entries).some((entry) => !entry.evicted && entry.sha256 === name)) continue;
      await fs.unlink(path.join(files, name)).catch(() => {});
    }
  }

  function totalUniqueBytes(state: Index): number {
    const sizes = new Map<string, number>();
    for (const entry of Object.values(state.entries)) if (!entry.evicted) sizes.set(entry.sha256, entry.size);
    let total = 0;
    for (const size of sizes.values()) total += size;
    return total;
  }

  function evictToBudget(state: Index, keepKey: string): boolean {
    if (maxTotalBytes <= 0 || totalUniqueBytes(state) <= maxTotalBytes) return false;
    const ordered = Object.entries(state.entries)
      .filter(([key, entry]) => key !== keepKey && !entry.evicted)
      .sort(([, a], [, b]) => a.createdAt.localeCompare(b.createdAt));
    let evicted = false;
    for (const [key, entry] of ordered) {
      if (totalUniqueBytes(state) <= maxTotalBytes) break;
      state.entries[key] = { ...entry, evicted: true };
      evicted = true;
    }
    return evicted;
  }

  async function allowedWorkspace(requested: unknown): Promise<string | null> {
    if (typeof requested !== "string" || requested.length === 0) return null;
    const actual = await realpathOrNull(path.resolve(requested));
    if (!actual) return null;
    for (const workspace of await workspaces()) {
      const known = await realpathOrNull(path.resolve(workspace));
      if (known && known === actual) return actual;
    }
    return null;
  }

  async function attempt(workspaceRoot: string, threadId: string, itemId: string, relative: string): Promise<SnapshotResult> {
    const folder = await allowedWorkspace(workspaceRoot);
    if (!folder) throw fail("That folder is not one of this machine's Bot workspaces.", 400);
    const key = keyFor(folder, threadId, itemId, relative);
    let state: Index;
    try { state = await load(); }
    catch (error) {
      log("file snapshots: the index is unreadable", error);
      return { kind: "unavailable" };
    }
    const existing = state.entries[key];
    if (existing) {
      const stored = await fs.stat(path.join(files, existing.sha256)).catch(() => null);
      // Never fall back to the workspace here: that would substitute an edited file for this message's snapshot.
      return stored?.isFile() ? { kind: "ready", snapshot: publicSnapshot(existing) } : { kind: "unavailable" };
    }

    const candidate = path.resolve(folder, relative);
    if (!within(folder, candidate)) throw fail("That file is outside the Bot's workspace.", 400);
    const file = await realpathOrNull(candidate);
    if (!file) return { kind: "missing" };
    if (!within(folder, file)) throw fail("That file is outside the Bot's workspace.", 400);
    const stat = await fs.stat(file).catch(() => null);
    if (!stat?.isFile()) return { kind: "missing" };
    if (stat.size > maxBytes) throw fail("That file is too large to keep as a snapshot.", 413);

    let bytes: Buffer;
    try { bytes = await fs.readFile(file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "missing" };
      throw error;
    }
    if (bytes.length > maxBytes) throw fail("That file is too large to keep as a snapshot.", 413);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    writing.set(sha256, (writing.get(sha256) ?? 0) + 1);
    try {
      await fs.mkdir(files, { recursive: true });
      const stored = path.join(files, sha256);
      const exists = await fs.stat(stored).catch(() => null);
      if (!exists?.isFile()) {
        const temporary = `${stored}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
        await fs.writeFile(temporary, bytes, { mode: 0o600 });
        await atomicRename(temporary, stored);
      }
      const name = path.basename(relative);
      const entry: IndexEntry = {
        sha256,
        name,
        size: bytes.length,
        mimeType: snapshotMimeType(name),
        createdAt: new Date().toISOString(),
        threadId,
        itemId,
        workspaceRoot: folder,
        path: relative,
      };
      state.entries[key] = entry;
      const evicted = evictToBudget(state, key);
      await save(state);
      if (evicted) await pruneUnreferencedBlobs(state);
      return { kind: "ready", snapshot: publicSnapshot(entry) };
    } finally {
      const left = (writing.get(sha256) ?? 1) - 1;
      if (left > 0) writing.set(sha256, left); else writing.delete(sha256);
    }
  }

  async function removeMatching(predicate: (entry: IndexEntry) => boolean): Promise<number> {
    let state: Index;
    try { state = await load(); }
    catch { return 0; }
    let removed = 0;
    for (const [key, entry] of Object.entries(state.entries)) {
      if (predicate(entry)) {
        delete state.entries[key];
        removed++;
      }
    }
    if (removed > 0) {
      await save(state);
      await pruneUnreferencedBlobs(state);
    }
    return removed;
  }

  return {
    async snapshot({
      workspaceRoot,
      threadId,
      itemId,
      path: relative,
    }: {
      workspaceRoot: unknown;
      threadId: unknown;
      itemId: unknown;
      path: unknown;
    }): Promise<SnapshotResult> {
      const normalized = snapshotRelativePath(relative);
      if (!normalized) throw fail("Send a workspace-relative file path.", 400);
      if (typeof workspaceRoot !== "string" || !workspaceRoot) throw fail("Send the Bot's workspace folder.", 400);
      const safeThread = snapshotScopeId(threadId);
      if (!safeThread) throw fail("Send the conversation id for this snapshot.", 400);
      const safeItem = snapshotScopeId(itemId);
      if (!safeItem) throw fail("Send the message id for this snapshot.", 400);
      const key = `${workspaceRoot}\0${safeThread}\0${safeItem}\0${normalized}`;
      const running = pending.get(key);
      if (running) return running;
      const work = attempt(workspaceRoot, safeThread, safeItem, normalized).finally(() => pending.delete(key));
      pending.set(key, work);
      return work;
    },

    /** The stored bytes for a content id, or null when the snapshot is gone. */
    async read(id: unknown): Promise<{ file: string; size: number } | null> {
      if (typeof id !== "string" || !SHA256.test(id)) return null;
      const file = path.join(files, id);
      const stat = await fs.stat(file).catch(() => null);
      return stat?.isFile() ? { file, size: stat.size } : null;
    },

    /** Remove all snapshots belonging to a deleted conversation and prune unreferenced blobs. */
    async deleteByThread(threadId: unknown): Promise<number> {
      const safeThread = snapshotScopeId(threadId);
      if (!safeThread) return 0;
      return removeMatching((entry) => entry.threadId === safeThread);
    },

    /** Remove all snapshots belonging to a deleted Bot workspace and prune unreferenced blobs. */
    async deleteByWorkspace(workspaceRoot: unknown): Promise<number> {
      if (typeof workspaceRoot !== "string" || !workspaceRoot) return 0;
      // Bot deletion has usually moved the folder to the trash already, so resolve through its parent:
      // entries store real paths, and a symlinked data folder (macOS /var, /tmp) must still match.
      const absolute = path.resolve(workspaceRoot);
      const parent = await realpathOrNull(path.dirname(absolute));
      const resolved = (await realpathOrNull(absolute)) ?? (parent ? path.join(parent, path.basename(absolute)) : absolute);
      const same = (a: string, b: string) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
      return removeMatching((entry) => same(entry.workspaceRoot, resolved));
    },
  };
}

export type FileSnapshots = ReturnType<typeof createFileSnapshots>;

/** Stream stored bytes, honouring a single byte range so audio and video can seek. */
export function snapshotStream(file: string, range: string | undefined, size: number): { status: number; headers: Record<string, string | number>; body: Readable } {
  const match = /^bytes=(\d*)-(\d*)$/.exec(range ?? "");
  if (!match) return { status: 200, headers: { "accept-ranges": "bytes", "content-length": size }, body: createReadStream(file) };
  // `bytes=-N` asks for the last N bytes; `bytes=N-` asks from N to the end.
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2] || 0));
  const end = match[2] && match[1] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= size) {
    return { status: 416, headers: { "content-range": `bytes */${size}` }, body: Readable.from([]) };
  }
  return {
    status: 206,
    headers: { "accept-ranges": "bytes", "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 },
    body: createReadStream(file, { start, end }),
  };
}
