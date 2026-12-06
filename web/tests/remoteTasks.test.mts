import assert from "node:assert/strict";
import { test } from "node:test";
import { keepTasksOf, mergeTasks, tagTask } from "../src/lib/remoteTasks.ts";
import type { ScheduledTask } from "../src/lib/types.ts";

const task = (id: string, environmentId?: string, title = id) => ({ id, title, ...(environmentId ? { environmentId } : {}) }) as ScheduledTask;
const ids = (tasks: ScheduledTask[]) => tasks.map((entry) => `${entry.environmentId ?? "local"}:${entry.id}`);

test("each machine's push replaces only its own routines, and remote ones carry their machine", () => {
  let tasks = mergeTasks([], undefined, [task("a"), task("b")]);
  assert.deepEqual(ids(tasks), ["local:a", "local:b"]);
  tasks = mergeTasks(tasks, "nas", [task("n1"), task("n2")]);
  tasks = mergeTasks(tasks, "mac", [task("m1")]);
  assert.deepEqual(ids(tasks), ["local:a", "local:b", "mac:m1", "nas:n1", "nas:n2"]);
  // This machine's list changes: the paired machines' routines stay.
  tasks = mergeTasks(tasks, undefined, [task("b"), task("c")]);
  assert.deepEqual(ids(tasks), ["local:b", "local:c", "mac:m1", "nas:n1", "nas:n2"]);
  // One machine's push never reorders or drops another's.
  tasks = mergeTasks(tasks, "nas", [task("n2")]);
  assert.deepEqual(ids(tasks), ["local:b", "local:c", "mac:m1", "nas:n2"]);
  assert.deepEqual(ids(mergeTasks(tasks, "mac", [])), ["local:b", "local:c", "nas:n2"]);
});

test("an id two machines share names one routine: this machine's first, then the paired machines in their fixed order", () => {
  const tasks = mergeTasks(mergeTasks([task("same", undefined, "here")], "nas", [task("same", undefined, "there"), task("n1")]), "mac", [task("n1")]);
  assert.deepEqual(ids(tasks), ["local:same", "mac:n1"]);
  assert.equal(tasks[0].title, "here");
});

test("a routine is tagged with a paired machine, and never with this one", () => {
  const remote = tagTask(task("a"), "nas");
  assert.equal(remote.environmentId, "nas");
  assert.equal(tagTask(remote, "nas"), remote, "an unchanged routine keeps its identity");
  const own = tagTask(task("a", "nas"), undefined);
  assert.equal("environmentId" in own, false);
  const plain = task("a");
  assert.equal(tagTask(plain, undefined), plain);
});

test("an unpaired machine takes its routines with it; a paired one that sleeps keeps them", () => {
  const tasks = [task("a"), task("n1", "nas"), task("m1", "mac")];
  assert.equal(keepTasksOf(tasks, new Set(["nas", "mac"])), tasks, "nothing left, nothing changes");
  assert.deepEqual(ids(keepTasksOf(tasks, new Set(["nas"]))), ["local:a", "nas:n1"]);
  assert.deepEqual(ids(keepTasksOf(tasks, new Set())), ["local:a"]);
});
