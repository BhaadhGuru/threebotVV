import { routineOwner, type RoutineRecord } from "./routineAlerts.ts";
import { threadGroupOf, type ThreadGroupMachines, type ThreadPlace } from "./threadGroups.ts";
import type { Bot, ScheduledTask, Subagent, ThreadGroup, ThreadShell } from "./types.ts";

export const WORK_DAY = 24 * 60 * 60 * 1_000;

const active = new Set(["pending", "preparing", "queued", "starting", "running", "waiting"]);
const terminal: Record<string, "Completed" | "Failed" | "Cancelled" | undefined> = {
  completed: "Completed", failed: "Failed", cancelled: "Cancelled", interrupted: "Cancelled", rolled_back: "Cancelled",
};

export type RoutineOrigin = { taskId: string; runId: string };

export function workRoots(bots: Bot[], tasks: ScheduledTask[], records: Record<string, RoutineRecord>) {
  const roots = new Map<string, Bot>();
  const unbound = new Map<string, Bot>();
  const routineProjects = new Set<string>();
  for (const task of tasks) {
    const owner = routineOwner(task, bots, records);
    if (owner.kind !== "bot") continue;
    if (task.threadId && task.threadMode !== "new_thread") roots.set(task.threadId, owner.bot);
    else {
      unbound.set(task.id, owner.bot);
      routineProjects.add(task.projectId);
    }
  }
  for (const bot of bots) if (bot.mainThreadId) roots.set(bot.mainThreadId, bot);
  return { roots, unbound, routineProjects };
}

export type WorkAncestry = {
  threads: Record<string, ThreadShell>;
  environmentKey: (environmentId: string, threadId: string) => string;
  delegates: ReadonlyMap<string, string>;
};

/** Follow the nearest owner across local families and explicit machine links. */
function findWorkAncestor<T>(id: string, { threads, environmentKey, delegates }: WorkAncestry, find: (id: string) => T | undefined): T | undefined {
  const seen = new Set<string>();
  let next: string | undefined = id;
  while (next && !seen.has(next)) {
    const match = find(next);
    if (match) return match;
    seen.add(next);
    const thread: ThreadShell | undefined = threads[next];
    const delegate: ThreadShell["delegatedFrom"] = thread?.delegatedFrom;
    const parent: string | null | undefined = thread?.lineage?.parentThreadId;
    const remoteParent = delegates.get(next);
    if (delegate) next = environmentKey(delegate.environmentId, delegate.threadId);
    else if (remoteParent) next = remoteParent;
    else if (parent && threads[parent]) next = parent;
    else {
      if (parent && !seen.has(parent)) {
        const match = find(parent);
        if (match) return match;
      }
      next = thread?.lineage?.rootThreadId;
    }
  }
}

/** Each Bot's T3 thread group: its main thread's, on a machine with Thread groups on. */
export type BotGroups = { machines: ThreadGroupMachines; owners: ReadonlyMap<string, Bot> };

/**
 * T3 puts a Bot's main thread and the threads it launches in one group, across projects and machines.
 * A group that two Bots' main threads share (someone grouped them by hand) belongs to neither.
 */
export function botGroups(bots: Bot[], ancestry: WorkAncestry, machines: ThreadGroupMachines): BotGroups {
  const owners = new Map<string, Bot | null>();
  for (const bot of bots) {
    if (!bot.mainThreadId) continue;
    const environmentId = bot.activeEnvironmentId ?? bot.environmentId;
    const key = environmentId && environmentId !== "local" ? ancestry.environmentKey(environmentId, bot.mainThreadId) : bot.mainThreadId;
    const group = threadGroupOf(ancestry.threads[key], machines);
    if (group) owners.set(group.id, owners.has(group.id) && owners.get(group.id) !== bot ? null : bot);
  }
  for (const [id, bot] of owners) if (!bot) owners.delete(id);
  return { machines, owners: owners as Map<string, Bot> };
}

/**
 * The Bot a thread works for. Its family and machine links decide first; only a thread with no owner
 * there joins the Bot whose group it (or an ancestor) is in. So a group never takes a thread, least of all
 * another Bot's main thread, from the Bot whose conversation started it.
 */
export function workOwner(id: string, ancestry: WorkAncestry, roots: Map<string, Bot>, groups?: BotGroups) {
  const owner = findWorkAncestor(id, ancestry, (key) => roots.get(key));
  if (owner || !groups?.owners.size) return owner;
  return findWorkAncestor(id, ancestry, (key) => {
    const group = threadGroupOf(ancestry.threads[key], groups.machines);
    return group ? groups.owners.get(group.id) : undefined;
  });
}

export type WorkState =
  | { group: "needs"; status: "Needs you"; request: { kind: "inline"; id: string } | { kind: "linked" }; at: string }
  /** A run that failed or hit an error since the user last opened the thread, within the last day. */
  | { group: "needs"; status: "Failed"; request: null; at: string }
  | { group: "working"; status: "Working"; at: string | null }
  | { group: "done"; status: "Completed" | "Failed" | "Cancelled"; at: string };

export type WorkRow = {
  id: string; title: string; bot: Bot; inApp: boolean;
  /** Its T3 thread group, while its machine has Thread groups on. */
  threadGroup?: ThreadGroup | null;
  place?: ThreadPlace;
} & WorkState;

export function workState(thread: ThreadShell | undefined, agent?: Subagent, now = Date.now()): WorkState | undefined {
  const request = thread?.pendingRuntimeRequest;
  if (request && !thread.archivedAt) return { group: "needs", status: "Needs you", request: { kind: "inline", id: request.id }, at: thread.updatedAt };

  // Native subagents can have a chat shell without a run. Their parent records the outcome.
  const shellStatus = thread?.activityRunStatus ?? thread?.status;
  const shellAt = shellStatus && active.has(shellStatus) ? thread?.activityRunStartedAt ?? thread?.latestRunStartedAt ?? thread?.latestRunRequestedAt
    : thread?.latestRunCompletedAt ?? thread?.latestRunStartedAt ?? thread?.latestRunRequestedAt;
  const newerAgent = agent && !agent.remoteChild && thread && agent.updatedAt > (shellAt ?? thread.updatedAt);
  const ownRun = thread && !newerAgent && (thread.latestRunId || thread.activeRunId || (thread.activityRunStatus ?? thread.status) !== "idle");
  const status = ownRun ? shellStatus : agent?.status;
  if (!status || (!ownRun && agent?.remoteChild?.stoppedThere && active.has(status))) return;
  if (!thread?.archivedAt && (active.has(status) || (ownRun && thread.activeRunId))) {
    const at = ownRun
      ? thread.activityRunStartedAt ?? thread.latestRunStartedAt ?? thread.latestRunRequestedAt ?? thread.latestUserMessageAt
      : agent?.startedAt;
    return { group: "working", status: "Working", at: at ?? null };
  }

  const at = ownRun
    ? thread.latestRunCompletedAt === undefined
      ? status === "idle" ? thread.latestVisibleMessage?.role === "assistant" ? thread.latestVisibleMessage.updatedAt : null : thread.updatedAt
      : thread.latestRunCompletedAt
    : agent?.completedAt ?? agent?.updatedAt;
  const outcome = terminal[status] ?? (status === "idle" && ownRun ? "Completed" : undefined);
  if (!outcome || !at || !Number.isFinite(Date.parse(at))) return;
  // Same rule as the coral dot: a failure waits on the user until they open the thread.
  const failed = outcome === "Failed" || !!thread?.lastErrorClass;
  const unseen = !thread?.lastVisitedAt || Date.parse(at) > Date.parse(thread.lastVisitedAt);
  if (ownRun && failed && unseen && !thread.archivedAt && Date.parse(at) >= now - WORK_DAY) return { group: "needs", status: "Failed", request: null, at };
  return { group: "done", status: ownRun && failed ? "Failed" : outcome, at };
}

const rank = (row: WorkState) => row.group === "needs" ? row.request ? 0 : 1 : row.group === "working" ? 2 : 3;

/** Requests first, then failures, then working and done; newest first within each. */
export function compareWork(a: WorkState & { id: string }, b: WorkState & { id: string }) {
  return rank(a) - rank(b) || (b.at ?? "").localeCompare(a.at ?? "") || a.id.localeCompare(b.id);
}

export function needsYouCount(rows: readonly WorkState[]) {
  return rows.reduce((count, row) => count + (row.group === "needs" ? 1 : 0), 0);
}

export function recentWork(thread: ThreadShell, now: number) {
  const state = workState(thread, undefined, now);
  return state && (state.group !== "done" || Date.parse(state.at) >= now - WORK_DAY) ? state : undefined;
}

/** A routine may have finished before its children, including delegates on another machine. */
export function routineWorkRoots(ancestry: WorkAncestry, roster: ReturnType<typeof workRoots>, now: number, activeDelegates: string[], findLinkedWork: boolean) {
  const roots = new Map<string, { thread: ThreadShell; recent: boolean }>();
  const routineRoot = (id: string) => {
    const thread = ancestry.threads[id];
    if (thread?.latestRunId && !thread.environmentId && !thread.lineage?.parentThreadId && roster.routineProjects.has(thread.projectId)) return thread;
  };
  const recent = Object.values(ancestry.threads).filter((thread) => recentWork(thread, now)).map((thread) => thread.id);
  for (const id of [...recent, ...activeDelegates]) {
    if (workOwner(id, ancestry, roster.roots)) continue;
    const root = findWorkAncestor(id, ancestry, routineRoot);
    if (root) roots.set(root.id, { thread: root, recent: true });
  }
  if (findLinkedWork) {
    // A link-only task can hold work without a corresponding shell on this machine. Probe the
    // routine's origin once and retain old parents only when their projection still has remote work.
    for (const id of Object.keys(ancestry.threads)) {
      if (roots.has(id) || roster.roots.has(id)) continue;
      const root = routineRoot(id);
      if (root) roots.set(id, { thread: root, recent: false });
    }
  }
  return [...roots.values()];
}
