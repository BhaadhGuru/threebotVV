import assert from "node:assert/strict";
import { test } from "node:test";
import { buildOnce, entryChunk } from "./support.mts";
import { fileURLToPath } from "node:url";

// A report a non-Bot thread sends a Bot (launched thread, delegated task, thread on another machine)
// collapses into one line like a Bot-to-Bot message, instead of the whole raw message.
const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  plugins: [{
    name: "thread-reports-test-entry",
    resolveId: (id) => id.endsWith("virtual:thread-reports-test") ? "\0thread-reports-test" : undefined,
    load: (id) => id === "\0thread-reports-test" ? `export { buildEntries } from ${JSON.stringify(`${src}lib/transcript.ts`)};` : undefined,
  }],
  ssr: { noExternal: true },
  build: { ssr: "virtual:thread-reports-test", write: false },
});
const entry = entryChunk(bundle);
assert.ok(entry, "test bundle has an entry point");
const { buildEntries: build } = await import(`data:text/javascript;base64,${Buffer.from(entry.code).toString("base64")}`);

// Leave out the day divider each list starts with.
const buildEntries = (items: unknown[], context: unknown) => build(items, context).filter((e: { kind: string }) => e.kind !== "date");
const beta = { slug: "beta", name: "Beta", mainThreadId: "thread-beta" };
const ctx = { bot: { name: "Main", workspaceRoot: "/w" }, botsByThread: new Map([["thread-beta", beta]]), tasks: [], requests: {} };
let ordinal = 0;
const message = (text: string, extra: Record<string, unknown> = {}) => ({
  id: `item-${++ordinal}`, threadId: "thread-main", runId: "run-1", ordinal, status: "completed", title: null, type: "user_message",
  messageId: `message-${ordinal}`, startedAt: "2026-12-06T10:00:00.000Z", completedAt: null, updatedAt: "2026-12-06T10:00:00.000Z",
  parentItemId: null, attachments: [], createdBy: "agent", creationSource: "mcp", text, ...extra,
});
const report = "From api open-conversations: MERGED\n\nPR #12 merged as abc123.\n\n- tests pass\n- screenshots attached";
const kinds = (entries: { kind: string }[]) => entries.map((e) => e.kind);

test("a Bot's message stays a compact Bot event", () => {
  const entries = buildEntries([message("From Beta: The sample is ready.", { senderThreadId: "thread-beta" })], ctx);
  assert.deepEqual(kinds(entries), ["bot-event"]);
  assert.deepEqual(entries[0].bots, [beta]);
});

test("a launched thread's report collapses to one line that opens the full message and its thread", () => {
  const entries = buildEntries([message(report, { senderThreadId: "mcp:launch:abc" })], ctx);
  assert.deepEqual(kinds(entries), ["thread-report"]);
  assert.equal(entries[0].title, "api open-conversations");
  assert.equal(entries[0].summary, "MERGED");
  assert.equal(entries[0].text, report);
  assert.deepEqual(entries[0].sender, { threadId: "mcp:launch:abc", environmentId: null });
});

test("without a From prefix, a local sender is named by its thread title", () => {
  const entries = buildEntries([message("**Done.** All checks green.", { senderThreadId: "mcp:launch:abc" })], { ...ctx, threadTitle: (id: string) => id === "mcp:launch:abc" ? "Fix login" : undefined });
  assert.equal(entries[0].kind, "thread-report");
  assert.equal(entries[0].title, "Fix login");
  assert.equal(entries[0].summary, "Done. All checks green.");
});

test("a thread on another machine reports with its machine, title and thread", () => {
  const linkedSender = { environmentId: "env-air", threadId: "mcp:launch:remote", title: "threebot maintainer" };
  const entries = buildEntries([message("From threebot maintainer. **FULL SEND.** Fix the bug.\n\nDetails follow.", { linkedSender })], ctx);
  assert.deepEqual(kinds(entries), ["thread-report"]);
  assert.equal(entries[0].title, "threebot maintainer");
  assert.equal(entries[0].summary, "FULL SEND. Fix the bug.");
  assert.deepEqual(entries[0].sender, { threadId: "mcp:launch:remote", environmentId: "env-air" });
});

test("an agent message with no known sender still collapses, without a thread link", () => {
  const long = `From Delegate: ${"word ".repeat(40)}`;
  const entries = buildEntries([message(long)], ctx);
  assert.deepEqual(kinds(entries), ["thread-report"]);
  assert.equal(entries[0].title, "Delegate");
  assert.equal(entries[0].sender, null);
  assert.ok(entries[0].summary.length <= 80 && entries[0].summary.endsWith("…"));
  const unnamed = buildEntries([message("Plain report.")], ctx);
  assert.equal(unnamed[0].title, "Another thread");
});

test("the user's own messages stay bubbles", () => {
  const entries = buildEntries([message("From me: hello", { createdBy: "user", creationSource: "web" })], ctx);
  assert.deepEqual(kinds(entries), ["user"]);
  assert.equal(entries[0].text, "From me: hello");
});

test("a known title wins over a colon later in the first line, and the summary keeps identifiers", () => {
  const linkedSender = { environmentId: "env-air", threadId: "mcp:launch:remote", title: "Sample review" };
  const entries = buildEntries([message("From Sample review. Status: PR #12 fixes fix_auth in `web`.", { linkedSender })], ctx);
  assert.equal(entries[0].title, "Sample review");
  assert.equal(entries[0].summary, "Status: PR #12 fixes fix_auth in web.");
  const titled = buildEntries([message("## Report from TrueNAS: done", { senderThreadId: "mcp:launch:abc" })], { ...ctx, threadTitle: () => "Truenas" });
  assert.equal(titled[0].title, "Truenas");
  assert.equal(titled[0].summary, "Report from TrueNAS: done");
});
