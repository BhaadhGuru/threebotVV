import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { deleteThreadSnapshots, resetFileSnapshots, workspaceFileSnapshot } from "../src/lib/fileSnapshots.ts";

beforeEach(() => resetFileSnapshots());
afterEach(() => mock.restoreAll());

test("snapshots are cached per (workspaceRoot, threadId, itemId, path) so a revised file in a new message gets its own request", async () => {
  const requests: Array<Record<string, string>> = [];
  mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, string>;
    requests.push(body);
    const id = body.itemId === "m1" ? "a".repeat(64) : "b".repeat(64);
    return new Response(JSON.stringify({
      snapshot: { id, name: "report.md", size: body.itemId === "m1" ? 12 : 24, mimeType: "text/markdown; charset=utf-8", sha256: id, url: `/api/file-snapshots/${id}/report.md` },
    }), { status: 200 });
  });

  const first = await workspaceFileSnapshot("/ws/bot", "t1", "m1", "library/report.md");
  const repeat = await workspaceFileSnapshot("/ws/bot", "t1", "m1", "library/report.md");
  const second = await workspaceFileSnapshot("/ws/bot", "t1", "m2", "library/report.md");

  assert.equal(first.kind, "ready");
  assert.equal(repeat.kind, "ready");
  assert.equal(second.kind, "ready");
  assert.equal(first.snapshot.id, "a".repeat(64));
  assert.equal(repeat.snapshot.id, "a".repeat(64));
  assert.equal(second.snapshot.id, "b".repeat(64));
  assert.equal(requests.length, 2, "same message reuses cache; new message fetches fresh snapshot");
});

test("410 reports unavailable, 404 from an older gateway falls back to unsupported, and deleteThreadSnapshots clears cache", async () => {
  let calls = 0;
  const deletedUrls: string[] = [];
  mock.method(globalThis, "fetch", async (url: unknown, init?: RequestInit) => {
    if (init?.method === "DELETE") {
      deletedUrls.push(String(url));
      return new Response(JSON.stringify({ ok: true, deleted: 1 }), { status: 200 });
    }
    calls++;
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, string>;
    if (body.itemId === "gone") return new Response(JSON.stringify({ error: "gone" }), { status: 410 });
    if (body.itemId === "old-gw") return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    const id = "c".repeat(64);
    return new Response(JSON.stringify({
      snapshot: { id, name: "a.txt", size: 5, mimeType: "text/plain", sha256: id, url: `/api/file-snapshots/${id}/a.txt` },
    }), { status: 200 });
  });

  assert.equal((await workspaceFileSnapshot("/ws/bot", "t1", "gone", "a.txt")).kind, "unavailable");
  assert.equal((await workspaceFileSnapshot("/ws/bot", "t1", "old-gw", "a.txt")).kind, "unsupported");
  assert.equal((await workspaceFileSnapshot("/ws/bot", "t1", "live", "a.txt")).kind, "ready");
  assert.equal(calls, 3);

  await deleteThreadSnapshots("t1");
  assert.deepEqual(deletedUrls, ["/api/file-snapshots?threadId=t1"]);

  // After clearing t1 from cache, requesting again hits the server.
  assert.equal((await workspaceFileSnapshot("/ws/bot", "t1", "live", "a.txt")).kind, "ready");
  assert.equal(calls, 4);
});
