import assert from "node:assert/strict";
import { test } from "node:test";
import type { Bot, ScheduledTask, Subagent, ThreadShell } from "../src/lib/types.ts";
import { compareWork, needsYouCount, recentWork, routineWorkRoots, workOwner, workRoots, workState, WORK_DAY } from "../src/lib/workOverview.ts";

const at = "2026-11-28T12:00:00.000Z";
const model = { instanceId: "fixture", model: "fixture" };
const shell = (id: string, overrides: Partial<ThreadShell> = {}): ThreadShell => ({
  id, title: id, projectId: "shared", status: "idle", latestRunId: null, activeRunId: null,
  pendingRuntimeRequest: null, latestVisibleMessage: null, latestUserMessageAt: null, lastVisitedAt: null,
  modelSelection: model, runtimeMode: "auto", lineage: { parentThreadId: null, rootThreadId: id, relationshipToParent: null },
  createdAt: at, updatedAt: at, archivedAt: null, ...overrides,
});

test("Bot work follows ancestry and delegation without adopting unrelated project threads", () => {
  const alpha: Bot = { slug: "alpha", name: "Alpha", shape: "sphere", color: "blue", mainThreadId: "main", projectId: "shared", adopted: true, workspaceRoot: "/sample", label: "", section: null, pinned: false, hidden: false, primary: true, notifications: false, createdAt: at };
  const task: ScheduledTask = { id: "task", title: "Task", prompt: "", enabled: true, projectId: "shared", threadId: null, schedule: { type: "interval", everyMs: 60_000 } };
  const { roots, unbound } = workRoots([alpha], [task], { task: { bot: "alpha" } });
  assert.equal(unbound.get("task"), alpha);
  const key = (environmentId: string, threadId: string) => environmentId === "local" ? threadId : `${environmentId}:${threadId}`;
  const remote = key("other", "delegate");
  const threads = {
    main: shell("main"),
    side: shell("side", { lineage: { rootThreadId: "main", parentThreadId: "main", relationshipToParent: "fork", sideChat: true } }),
    nested: shell("nested", { lineage: { rootThreadId: "main", parentThreadId: "side", relationshipToParent: "subagent" } }),
    [remote]: shell(remote, { delegatedFrom: { environmentId: "local", threadId: "nested" } }),
    [key("other", "old-delegate")]: shell(key("other", "old-delegate")),
    [key("other", "old-delegate-child")]: shell(key("other", "old-delegate-child"), { lineage: { rootThreadId: key("other", "old-delegate"), parentThreadId: key("other", "old-delegate"), relationshipToParent: "fork" } }),
    personal: shell("personal"),
  };
  const ancestry = { threads, environmentKey: key, delegates: new Map([[key("other", "old-delegate"), "nested"]]) };
  assert.equal(workOwner("nested", ancestry, roots), alpha);
  assert.equal(workOwner(remote, ancestry, roots), alpha);
  assert.equal(workOwner("personal", ancestry, roots), undefined);
  assert.equal(workOwner(key("other", "old-delegate-child"), ancestry, roots), alpha);
  const routine = shell("routine", { latestRunId: "old-routine", latestRunCompletedAt: "2026-11-26T12:00:00.000Z", status: "completed" });
  const routineChild = shell("routine-child", { status: "running", lineage: { rootThreadId: routine.id, parentThreadId: routine.id, relationshipToParent: "subagent" } });
  const roster = workRoots([alpha], [task], { task: { bot: "alpha" } });
  assert.deepEqual(routineWorkRoots({ ...ancestry, threads: { routine, [routineChild.id]: routineChild } }, roster, Date.parse(at), [], false), [{ thread: routine, recent: true }]);
  const linkedEdge = { ...ancestry, threads: { routine }, delegates: new Map([[remote, routine.id]]) };
  assert.deepEqual(routineWorkRoots(linkedEdge, roster, Date.parse(at), [remote], true), [{ thread: routine, recent: true }]);
  assert.deepEqual(routineWorkRoots(linkedEdge, roster, Date.parse(at), [], true), [{ thread: routine, recent: false }]);
  const farChild = shell(remote, { environmentId: "other", status: "running", delegatedFrom: { environmentId: "local", threadId: routine.id } });
  assert.deepEqual(routineWorkRoots({ ...ancestry, threads: { routine, [remote]: farChild } }, roster, Date.parse(at), [], false), [{ thread: routine, recent: true }]);
});

test("a request takes priority over working, and Done uses the run's finish time", () => {
  const running = shell("alpha", { status: "completed", activityRunStatus: "running", activityRunStartedAt: at, activeRunId: "r" });
  const pending = { ...running, pendingRuntimeRequest: { id: "q", kind: "user_input", blocking: true } };
  assert.equal(workState(pending)?.group, "needs");
  assert.deepEqual(workState(running), { group: "working", status: "Working", at });
  const stopped = shell("beta", { status: "interrupted", latestRunCompletedAt: at, updatedAt: "2026-11-29T12:00:00.000Z" });
  assert.deepEqual(recentWork(stopped, Date.parse(at) + WORK_DAY), { group: "done", status: "Cancelled", at });
  assert.equal(recentWork(stopped, Date.parse(at) + WORK_DAY + 1), undefined);
  assert.equal(workState(shell("old", { status: "failed" }))?.group, "done");
  assert.equal(workState(shell("explicitly-unfinished", { status: "failed", latestRunCompletedAt: null })), undefined);
});

test("a native child without a run takes the parent task's actual outcome", () => {
  const agent: Subagent = { id: "native", title: "Review", status: "failed", childThreadId: "child", startedAt: at, completedAt: at, updatedAt: at, result: null };
  assert.deepEqual(workState(shell("child"), agent), { group: "done", status: "Failed", at });
  assert.equal(workState(undefined, { ...agent, status: "running", remoteChild: { threadId: "remote", environmentId: "other", stoppedThere: true } }), undefined);
  const stale = shell("child", { latestRunId: "earlier", status: "completed", latestRunCompletedAt: "2026-11-27T12:00:00.000Z", updatedAt: "2026-11-29T12:00:00.000Z" });
  assert.deepEqual(workState(stale, { ...agent, status: "running" }), { group: "working", status: "Working", at });
});

test("Needs you covers requests on main and child threads, then unseen recent failures, in that order", () => {
  const alpha: Bot = { slug: "alpha", name: "Alpha", shape: "sphere", color: "blue", mainThreadId: "main", projectId: "shared", adopted: true, workspaceRoot: "/sample", label: "", section: null, pinned: false, hidden: false, primary: true, notifications: false, createdAt: at };
  const { roots } = workRoots([alpha], [], {});
  const now = Date.parse(at) + 60_000;
  const later = "2026-11-28T12:00:30.000Z";
  const threads = {
    main: shell("main", { status: "running", activeRunId: "r", pendingRuntimeRequest: { id: "secret", kind: "secret", blocking: true } }),
    child: shell("child", { status: "running", activeRunId: "c", updatedAt: later, pendingRuntimeRequest: { id: "approve", kind: "command", blocking: true },
      lineage: { rootThreadId: "main", parentThreadId: "main", relationshipToParent: "subagent" } }),
    failed: shell("failed", { status: "failed", latestRunId: "f", latestRunCompletedAt: later, lastVisitedAt: at, lineage: { rootThreadId: "main", parentThreadId: "main", relationshipToParent: "subagent" } }),
    errored: shell("errored", { status: "completed", latestRunId: "e", latestRunCompletedAt: at, lastErrorClass: "provider_error", lineage: { rootThreadId: "main", parentThreadId: "main", relationshipToParent: "subagent" } }),
    seen: shell("seen", { status: "failed", latestRunId: "s", latestRunCompletedAt: at, lastVisitedAt: later }),
    stale: shell("stale", { status: "failed", latestRunId: "o", latestRunCompletedAt: "2026-11-26T12:00:00.000Z" }),
    working: shell("working", { status: "running", activeRunId: "w", activityRunStartedAt: later }),
  };
  const ancestry = { threads, environmentKey: (_: string, id: string) => id, delegates: new Map<string, string>() };
  assert.equal(workOwner("child", ancestry, roots), alpha);
  const rows = Object.values(threads).flatMap((thread) => {
    const state = workState(thread, undefined, now);
    return state ? [{ id: thread.id, ...state }] : [];
  }).sort(compareWork);
  assert.deepEqual(rows.map((row) => [row.id, row.status]), [
    ["child", "Needs you"], ["main", "Needs you"], ["failed", "Failed"], ["errored", "Failed"],
    ["working", "Working"], ["seen", "Failed"], ["stale", "Failed"],
  ]);
  assert.deepEqual(rows.map((row) => row.group), ["needs", "needs", "needs", "needs", "working", "done", "done"]);
  assert.deepEqual(rows[0], { id: "child", group: "needs", status: "Needs you", request: { kind: "inline", id: "approve" }, at: later });
  assert.equal(new Set(rows.map((row) => row.id)).size, rows.length, "one row per thread");
  assert.equal(needsYouCount(rows), 4);
  // Archived threads have no dot, so they wait on nobody; an error stays a failure once seen.
  assert.deepEqual(workState({ ...threads.failed, archivedAt: later }, undefined, now), { group: "done", status: "Failed", at: later });
  assert.deepEqual(workState({ ...threads.errored, lastVisitedAt: later }, undefined, now), { group: "done", status: "Failed", at });
  // Opening the failed thread settles it into Done.
  assert.equal(workState({ ...threads.failed, lastVisitedAt: "2026-11-28T12:01:00.000Z" }, undefined, now)?.group, "done");
  // A native child's failure is the parent agent's to handle, so it stays in Done.
  const agent: Subagent = { id: "native", title: "Review", status: "failed", childThreadId: "kid", startedAt: at, completedAt: at, updatedAt: at, result: null };
  assert.equal(workState(undefined, agent, now)?.group, "done");
});
