import { resultObject, shortToolName } from "./botMessages";
import { isSideChat } from "./sideChats";
import { threadKey, threadTarget } from "./t3";
import { placeOf, threadGroupOf, type ThreadGroupMachines, type ThreadPlace } from "./threadGroups";
import type { Bot, Subagent, ThreadGroup, ThreadShell, TurnItem } from "./types";
import { isWorkflowStep } from "./workflowSteps";
import { workState } from "./workOverview";

export type BotThreadRow = {
  key: string; threadId: string; environmentId: string | null; title: string; status: "running" | "waiting" | "done" | "failed" | "stopped"; at: string | null;
  /** The Bot's T3 thread group, when this thread is in it. */
  threadGroup: ThreadGroup | null; place: ThreadPlace;
};

/** Thread groups per machine, and every Bot's main thread key: a group never lists another Bot's conversation. */
export type BotThreadGroups = { machines: ThreadGroupMachines; mains: ReadonlySet<string> };

/** Threads started with t3_thread_launch or create_threads have no lineage; only the tool result names them. */
export function launchedThreads(items: TurnItem[]): { threadId: string; environmentId: string | null }[] {
  return items.flatMap((item) => {
    const tool = shortToolName(String(item.toolName ?? ""));
    if (item.type !== "dynamic_tool" || (tool !== "t3_thread_launch" && tool !== "create_threads")) return [];
    // The live stream compacts the result to { threadId }; the full one carries it in structuredContent.
    const threadId = resultObject(item.output)?.threadId;
    const environmentId = resultObject(item.input)?.environmentId;
    return typeof threadId === "string" ? [{ threadId, environmentId: typeof environmentId === "string" ? environmentId : null }] : [];
  });
}

const STATUS = { needs: "waiting", working: "running", Completed: "done", Failed: "failed", Cancelled: "stopped" } as const;

/** The store key of the Bot's main thread, on the machine it is active on. */
export function botMainKey(bot: Bot) {
  const home = bot.activeEnvironmentId ?? bot.environmentId;
  return bot.mainThreadId && home && home !== "local" ? threadKey({ environmentId: home, threadId: bot.mainThreadId }) : bot.mainThreadId;
}

/**
 * Unsettled, unarchived threads the Bot's main conversation opened, oldest first, and the other threads in
 * its T3 thread group (other projects and machines) while that machine has Thread groups on. Same settled
 * rule as isSettled in the store.
 */
export function botThreadRows(bot: Bot, threads: Record<string, ThreadShell>, items: TurnItem[], subagents: Record<string, Subagent> = {}, groups: BotThreadGroups = { machines: {}, mains: new Set() }): BotThreadRow[] {
  const main = bot.mainThreadId;
  if (!main) return [];
  const mainKey = botMainKey(bot)!;
  const group = threadGroupOf(threads[mainKey], groups.machines);
  const agents = new Map(Object.values(subagents).flatMap((agent) => agent.childThreadId ? [[agent.childThreadId, agent] as const] : []));
  const shells = new Map<string, ThreadShell>();
  for (const thread of Object.values(threads)) if (thread.lineage?.parentThreadId === main || thread.delegatedFrom?.threadId === main) shells.set(thread.id, thread);
  for (const { threadId, environmentId } of launchedThreads(items)) {
    const thread = threads[threadId] ?? (environmentId ? threads[threadKey({ environmentId, threadId })] : undefined);
    if (thread) shells.set(thread.id, thread);
  }
  if (group) {
    for (const [key, thread] of Object.entries(threads)) {
      if (key !== mainKey && !groups.mains.has(key) && threadGroupOf(thread, groups.machines)?.id === group.id) shells.set(thread.id, thread);
    }
  }
  // ponytail: launches older than the loaded history are missed; server/bot-map.mts senderThreadId if that matters.
  return [...shells.values()]
    .filter((t) => t.id !== main && t.id !== mainKey && !isSideChat(t) && !isWorkflowStep(t) && !t.archivedAt && !(t.settledOverride === "settled" || (t.settledOverride !== "active" && t.settledAt)))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .flatMap((t) => {
      const state = workState(t, agents.get(t.id));
      if (!state) return [];
      const threadGroup = group && threadGroupOf(t, groups.machines)?.id === group.id ? group : null;
      return [{ key: t.id, threadId: threadTarget(t.id).threadId, environmentId: t.environmentId ?? null, title: t.title || "Thread", status: STATUS[state.group === "done" || state.status === "Failed" ? state.status : state.group], at: state.at, threadGroup, place: placeOf(t) }];
    });
}

/** Tap target: the T3 desktop app's scheme, or T3's hosted handoff on touch devices (Android App Links). */
export function t3AppLink(environmentId: string, threadId: string, coarse: boolean) {
  const path = `${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
  return coarse ? `https://app.t3.codes/threads/${path}` : `t3code://threads/${path}`;
}
