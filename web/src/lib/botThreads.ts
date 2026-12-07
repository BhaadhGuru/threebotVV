import { resultObject, shortToolName } from "./botMessages";
import { isSideChat } from "./sideChats";
import { threadKey, threadTarget } from "./t3";
import type { Bot, Subagent, ThreadShell, TurnItem } from "./types";
import { isWorkflowStep } from "./workflowSteps";
import { workState } from "./workOverview";

export type BotThreadRow = { key: string; threadId: string; environmentId: string | null; title: string; status: "running" | "waiting" | "done" | "failed" | "stopped"; at: string | null };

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

/** Unsettled, unarchived threads the Bot's main conversation opened, oldest first. Same settled rule as isSettled in the store. */
export function botThreadRows(bot: Bot, threads: Record<string, ThreadShell>, items: TurnItem[], subagents: Record<string, Subagent> = {}): BotThreadRow[] {
  const main = bot.mainThreadId;
  if (!main) return [];
  const agents = new Map(Object.values(subagents).flatMap((agent) => agent.childThreadId ? [[agent.childThreadId, agent] as const] : []));
  const shells = new Map<string, ThreadShell>();
  for (const thread of Object.values(threads)) if (thread.lineage?.parentThreadId === main || thread.delegatedFrom?.threadId === main) shells.set(thread.id, thread);
  for (const { threadId, environmentId } of launchedThreads(items)) {
    const thread = threads[threadId] ?? (environmentId ? threads[threadKey({ environmentId, threadId })] : undefined);
    if (thread) shells.set(thread.id, thread);
  }
  // ponytail: launches older than the loaded history are missed; server/bot-map.mts senderThreadId if that matters.
  return [...shells.values()]
    .filter((t) => t.id !== main && !isSideChat(t) && !isWorkflowStep(t) && !t.archivedAt && !(t.settledOverride === "settled" || (t.settledOverride !== "active" && t.settledAt)))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .flatMap((t) => {
      const state = workState(t, agents.get(t.id));
      if (!state) return [];
      return [{ key: t.id, threadId: threadTarget(t.id).threadId, environmentId: t.environmentId ?? null, title: t.title || "Thread", status: STATUS[state.group === "done" || state.status === "Failed" ? state.status : state.group], at: state.at }];
    });
}

/** Tap target: the T3 desktop app's scheme, or T3's hosted handoff on touch devices (Android App Links). */
export function t3AppLink(environmentId: string, threadId: string, coarse: boolean) {
  const path = `${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
  return coarse ? `https://app.t3.codes/threads/${path}` : `t3code://threads/${path}`;
}
