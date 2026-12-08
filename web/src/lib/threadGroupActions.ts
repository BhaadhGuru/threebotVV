// Group actions, loaded with the group heading only. Each thread's own machine applies the change, so a
// group across machines is one command per thread, and a machine can refuse its part.
import { get, set } from "../store/context";
import { threadClient, threadTarget } from "./t3";
import { threadGroupOf, validGroupName } from "./threadGroups";
import type { ThreadGroup } from "./types";

const message = (error: unknown) => {
  const text = error instanceof Error ? error.message : String(error);
  return text.length > 140 ? `${text.slice(0, 139)}…` : text;
};
const turnedOff = (error: unknown) => /Thread groups is off/i.test(message(error));

/** Every loaded, unarchived member of a group, on machines with Thread groups on. */
export function groupMembers(groupId: string): string[] {
  const { threads, threadGroups } = get();
  return Object.entries(threads).filter(([, thread]) => !thread.archivedAt && threadGroupOf(thread, threadGroups)?.id === groupId).map(([key]) => key);
}

export function machineLabel(key: string) {
  const { environmentId } = threadTarget(key);
  const machines = get().machines ?? [];
  const machine = environmentId ? machines.find((candidate) => candidate.environmentId === environmentId) : machines.find((candidate) => candidate.local);
  return machine?.label ?? (environmentId ? "another machine" : "this machine");
}

/** Why a machine refused, in words for a toast. An older T3 Code doesn't know the command at all. */
function reason(key: string, error: unknown) {
  if (turnedOff(error)) return `Thread groups is off on ${machineLabel(key)}`;
  return `${machineLabel(key)} refused it (${message(error)})`;
}

const setGroup = (key: string, group: ThreadGroup | null, expectedGroup: ThreadGroup | null) =>
  threadClient(key).dispatch({ type: "thread.group.set", threadId: threadTarget(key).threadId, group, expectedGroup });

/**
 * Moves every thread from one group to another, or out of it (null). All or nothing: when a machine
 * refuses, the threads that already changed go back, and the error says which machine and why.
 */
export async function moveThreads(keys: string[], from: ThreadGroup, to: ThreadGroup | null) {
  if (to && (to.id !== from.id || !validGroupName(to.name))) throw new Error("A group name is one line of up to 80 characters.");
  // Each thread is checked against the group it has: a machine that had groups off during a rename keeps the old name.
  const { threads, threadGroups } = get();
  const had = keys.map((key) => threadGroupOf(threads[key], threadGroups) ?? from);
  const results = await Promise.allSettled(keys.map((key, index) => setGroup(key, to, had[index])));
  const failed = keys.flatMap((key, index) => {
    const result = results[index];
    return result.status === "rejected" ? [{ key, error: result.reason as unknown }] : [];
  });
  if (!failed.length) return;
  const changed = keys.flatMap((_, index) => results[index].status === "fulfilled" ? [index] : []);
  const undone = await Promise.allSettled(changed.map((index) => setGroup(keys[index], had[index], to)));
  // A machine that turned the setting off reads as ungrouped from now on, as in T3 Code.
  for (const { key, error } of failed) {
    const machine = threadTarget(key).environmentId ?? "local";
    if (turnedOff(error)) set((s) => ({ threadGroups: { ...s.threadGroups, [machine]: false } }));
  }
  const stuck = undone.filter((result) => result.status === "rejected").length;
  throw new Error(`${reason(failed[0].key, failed[0].error)}. ${stuck ? `${stuck} thread${stuck === 1 ? "" : "s"} couldn't be put back; check the group in T3 Code.` : "Nothing changed."}`);
}

/** Settles each thread on its own machine. Settling isn't undone on a refusal: the error names what is left. */
export async function settleThreads(keys: string[]) {
  const results = await Promise.allSettled(keys.map((key) => threadClient(key).dispatch({ type: "thread.settle", threadId: threadTarget(key).threadId })));
  const index = results.findIndex((result) => result.status === "rejected");
  if (index < 0) return;
  const left = results.filter((result) => result.status === "rejected").length;
  throw new Error(`${reason(keys[index], (results[index] as PromiseRejectedResult).reason)}. ${left} of ${keys.length} thread${keys.length === 1 ? "" : "s"} stayed open.`);
}
