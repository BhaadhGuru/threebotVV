import { botThreadOwner, type BotThread } from "./auto-update.mts";
import { createUsageLedger, nextScanWatermark, turnsFromProjection, usageEntryFilter, type UsageEntry, type UsageProjection } from "./bot-usage.mts";
import type { Bot } from "./main-bot.mts";
import type { RoomsStore } from "./rooms.mts";
import { withTimeout } from "./timeout.mts";

export type UsageRoutine = { id?: string; projectId?: string | null; threadId?: string | null; threadMode?: string };

/** The dedicated room and linked routine threads of adopted Bots share the user's project. */
export async function usageBotRoster(bots: Bot[], tasks: UsageRoutine[] | null, rooms: Pick<RoomsStore, "list">) {
  const roomThreads = new Map<string, string[]>();
  if (bots.some((bot) => bot.adopted)) {
    for (const room of await rooms.list()) {
      for (const { slug, threadId } of [...room.members, ...room.formerMembers]) {
        if (!threadId) continue;
        const owned = roomThreads.get(slug) ?? [];
        owned.push(threadId);
        roomThreads.set(slug, owned);
      }
    }
  }
  const routineThreads = new Map(tasks?.flatMap((task) => task.id && task.threadId ? [[task.id, task.threadId] as const] : []));
  return bots.map((bot) => {
    const ownedThreadIds = roomThreads.get(bot.slug) ?? [];
    const routineThread = typeof bot.memoryTidyRoutineId === "string" ? routineThreads.get(bot.memoryTidyRoutineId) : undefined;
    return { ...bot, ownedThreadIds: routineThread ? [...ownedThreadIds, routineThread] : ownedThreadIds };
  });
}

type UsageThread = BotThread & { updatedAt?: string | null };

/** Scan each Bot on its active machine. Each machine advances only past its own completed reads. */
export function createUsagePass({ file, botsByEnvironment, shellThreads, usageRoutines, rooms, timeZone, projection }: {
  file: string;
  botsByEnvironment: () => Promise<Map<string, Bot[]>>;
  shellThreads: (omitIdleSubagents: boolean, environmentId: string) => Promise<UsageThread[]>;
  usageRoutines: (environmentId: string) => Promise<UsageRoutine[]>;
  rooms: Pick<RoomsStore, "list">;
  timeZone: () => Promise<string>;
  projection: (environmentId: string, threadId: string) => Promise<UsageProjection | null>;
}) {
  const ledger = createUsageLedger({ file });
  const scanned = new Map<string, number>();
  const failures = new Map<string, number>();
  const filters = new Map<string, (entry: UsageEntry) => boolean>();
  let lastPassAt = 0;
  let running = false;

  async function refresh() {
    if (running) return;
    running = true;
    try {
      const started = Date.now();
      const deadline = started + 60_000;
      let budget = 200;
      const [groups, zone] = await Promise.all([botsByEnvironment(), timeZone()]);
      const entries: UsageEntry[] = [];
      const marks = await Promise.all([...groups].map(async ([env, bots]) => {
        const threads = await shellThreads(false, env).catch(() => null);
        if (!threads) return;
        const needsTasks = bots.some((bot) => bot.adopted && bot.memoryTidyRoutineId);
        const tasks = needsTasks ? await usageRoutines(env).catch(() => null) : [];
        const owner = botThreadOwner(await usageBotRoster(bots, tasks, rooms));
        if (tasks) {
          const shared = new Map(bots.flatMap((bot) => bot.adopted && bot.projectId ? [[bot.slug, bot.projectId] as const] : []));
          const filter = usageEntryFilter(shared, new Map(threads.map((thread) => [thread.id, { projectId: thread.projectId, owner: owner(thread)?.slug }])));
          for (const bot of bots) filters.set(bot.slug, filter);
        }
        const previous = scanned.get(env) ?? 0;
        const since = previous || started - 7 * 24 * 60 * 60 * 1000;
        const candidates = threads.flatMap((thread) => {
          const updatedAt = Date.parse(thread.updatedAt ?? "") || started;
          const bot = updatedAt > since ? owner(thread) : undefined;
          return bot ? [{ thread, updatedAt, bot }] : [];
        }).sort((a, b) => a.updatedAt - b.updatedAt);
        const results: { updatedAt: number; read: boolean }[] = [];
        for (const { thread, updatedAt, bot } of candidates) {
          const left = deadline - Date.now();
          if (budget <= 0 || left <= 0) { results.push({ updatedAt, read: false }); break; }
          budget--;
          const value = await withTimeout(projection(env, thread.id), left, "usage pass out of time").catch(() => null);
          const key = JSON.stringify([env, thread.id]);
          if (value) {
            failures.delete(key);
            entries.push(...turnsFromProjection(value, { bot: bot.slug, timeZone: zone }));
            results.push({ updatedAt, read: true });
          } else if (Date.now() >= deadline) {
            results.push({ updatedAt, read: false });
            break;
          } else {
            // A deleted thread stops holding back this machine after three failed reads.
            const count = (failures.get(key) ?? 0) + 1;
            if (count >= 3) failures.delete(key);
            else failures.set(key, count);
            results.push({ updatedAt, read: count >= 3 });
          }
        }
        return [env, nextScanWatermark(previous, results)] as const;
      }));
      if (entries.length) { await ledger.add(entries); await ledger.save(); }
      for (const mark of marks) if (mark) scanned.set(...mark);
      lastPassAt = Date.now();
    } catch (error) {
      console.log(`usage ledger: ${(error as Error).message ?? "refresh failed"}`.slice(0, 200));
    } finally { running = false; }
  }

  return {
    refresh,
    get lastPassAt() { return lastPassAt; },
    rows: (options: Parameters<typeof ledger.rows>[0]) => ledger.rows({ ...options, include: (entry) => filters.get(entry.bot)?.(entry) ?? true }),
  };
}
