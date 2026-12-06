// Routines from every machine in one list. A routine on a paired machine carries that machine's
// `environmentId`, so its calls go to the T3 that owns it; this machine's own routines carry none.
import type { ScheduledTask } from "./types";

/**
 * Replaces one machine's routines in the list (`undefined` is this machine). This machine's come first,
 * then each paired machine's in a fixed order, so a push from one machine never reorders the others.
 * An id two machines share stays with the first, so an id still names one routine.
 */
export function mergeTasks(current: ScheduledTask[], environmentId: string | undefined, incoming: ScheduledTask[]): ScheduledTask[] {
  const groups = new Map<string, ScheduledTask[]>();
  for (const task of current) {
    const key = task.environmentId ?? "";
    if (key === (environmentId ?? "")) continue;
    const group = groups.get(key);
    if (group) group.push(task); else groups.set(key, [task]);
  }
  groups.set(environmentId ?? "", incoming.map((task) => tagTask(task, environmentId)));
  const seen = new Set<string>();
  return [...groups.keys()].sort().flatMap((key) => groups.get(key)!.filter((task) => !seen.has(task.id) && Boolean(seen.add(task.id))));
}

/** A routine as the list keeps it: tagged with its machine, or with no tag at all when it is this one's. */
export function tagTask<T extends ScheduledTask>(task: T, environmentId: string | undefined): T {
  if (environmentId) return task.environmentId === environmentId ? task : { ...task, environmentId };
  if (task.environmentId === undefined) return task;
  const { environmentId: _other, ...own } = task;
  return own as T;
}

/** The list without the routines of machines that are no longer paired; the same list when nothing left. */
export function keepTasksOf(current: ScheduledTask[], environmentIds: Set<string>): ScheduledTask[] {
  const kept = current.filter((task) => !task.environmentId || environmentIds.has(task.environmentId));
  return kept.length === current.length ? current : kept;
}
