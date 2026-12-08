import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../lib/api";
import { isProjectEnrichment } from "../lib/threadFamily";
import { environmentT3, threadKey, threadTarget } from "../lib/t3";
import type { Machine, Subagent, ThreadShell } from "../lib/types";
import { placeOf, threadGroupOf } from "../lib/threadGroups";
import { botGroups, compareWork, recentWork, routineWorkRoots, workOwner, workRoots, workState, WORK_DAY, type RoutineOrigin, type WorkRow } from "../lib/workOverview";
import { isWorkflowStep } from "../lib/workflowSteps";
import { pendingCardFor, withPendingCard } from "../lib/t3Cards";
import { loadThreadFamily, useApp, watchThread } from "../store";
import { scopedShell } from "../store/threadsSlice";
import { useLinkedWorkRequests } from "./useLinkedWorkRequests";

const NO_MACHINES: Machine[] = [];

type RemoteShellEvent =
  | ({ kind: "snapshot"; snapshot: { threads: ThreadShell[]; archivedThreads?: ThreadShell[] } } & { resolvedRepositoryIdentityRoots?: unknown })
  | { kind: "thread.updated"; thread: ThreadShell }
  | { kind: "thread.removed"; threadId: string };

function useRemoteWorkShells(environmentIds: string) {
  const [shells, setShells] = useState<Record<string, ThreadShell>>({});
  useEffect(() => {
    setShells({});
    if (!environmentIds) return;
    const unsubscribes = environmentIds.split("\n").map((environmentId) => {
      const client = environmentT3(environmentId);
      const key = (threadId: string) => threadKey({ environmentId, threadId });
      const scope = (thread: ThreadShell) => scopedShell(thread, environmentId);
      let disposed = false;
      let archiveGeneration = 0;
      const readArchive = () => {
        const generation = ++archiveGeneration;
        void client.call<{ threads: ThreadShell[] }>("orchestration.getArchivedShellSnapshot", {}).then(({ threads }) => {
          if (disposed || generation !== archiveGeneration) return;
          setShells((prev) => ({
            ...Object.fromEntries(threads.filter((thread) => !prev[key(thread.id)] || prev[key(thread.id)].archivedAt).map((thread) => [key(thread.id), scope(thread)])),
            ...Object.fromEntries(Object.entries(prev).filter(([, thread]) => thread.environmentId !== environmentId || !thread.archivedAt)),
          }));
        }).catch(() => {});
      };
      const subscribe = () => client.stream("orchestration.subscribeShell", {}, (event: RemoteShellEvent) => {
        if (event.kind === "snapshot") {
          if (isProjectEnrichment(event)) return;
          setShells((prev) => ({
            ...Object.fromEntries(Object.entries(prev).filter(([, thread]) => thread.environmentId !== environmentId || thread.archivedAt)),
            ...Object.fromEntries([...(event.snapshot.archivedThreads ?? []), ...event.snapshot.threads].map((thread) => [key(thread.id), scope(thread)])),
          }));
          readArchive();
        } else if (event.kind === "thread.updated") {
          setShells((prev) => ({ ...prev, [key(event.thread.id)]: scope(event.thread) }));
        } else if (event.kind === "thread.removed") {
          setShells((prev) => {
            const next = { ...prev };
            delete next[key(event.threadId)];
            return next;
          });
          readArchive();
        }
      });
      let stream = subscribe();
      const unsubscribe = client.onReconnect(() => { if (!stream.live()) stream = subscribe(); });
      return () => { disposed = true; unsubscribe(); stream.cancel(); };
    });
    return () => { for (const unsubscribe of unsubscribes) unsubscribe(); };
  }, [environmentIds]);
  return shells;
}

export const WorkRows = createContext<WorkRow[]>([]);

export function useWorkRows() {
  return useContext(WorkRows);
}

export function useWorkOverview(open: boolean): WorkRow[] {
  const bots = useApp((s) => s.bots);
  const local = useApp((s) => s.threads);
  const data = useApp((s) => s.threadData);
  const previews = useApp((s) => s.previews);
  const tasks = useApp((s) => s.tasks);
  const records = useApp((s) => s.routineAlerts);
  const connection = useApp((s) => s.connection);
  const machines = useApp((s) => s.machines) ?? NO_MACHINES;
  const direct = machines.filter((machine) => machine.route === "direct").map((machine) => machine.environmentId).sort().join("\n");
  const remote = useRemoteWorkShells(direct);
  // A step opened from search lands in the store through its projection; it is still not a row.
  const threads = useMemo(() => Object.fromEntries(Object.entries({ ...local, ...remote }).filter(([, thread]) => !isWorkflowStep(thread))), [local, remote]);
  const localEnvironment = machines.find((machine) => machine.local)?.environmentId;
  const environmentKey = useMemo(() => (environmentId: string, threadId: string) => (
    environmentId === localEnvironment ? threadId : threadKey({ environmentId, threadId })
  ), [localEnvironment]);
  const { agents, delegates } = useMemo(() => {
    const agents = new Map<string, Subagent>();
    const delegates = new Map<string, string>();
    for (const [parent, projection] of Object.entries(data)) {
      if (projection.stale) continue;
      const { environmentId } = threadTarget(parent);
      for (const agent of Object.values(projection.subagents ?? {})) {
        const id = agent.remoteChild ? environmentKey(agent.remoteChild.environmentId, agent.remoteChild.threadId)
          : agent.childThreadId ? threadKey({ environmentId, threadId: agent.childThreadId }) : null;
        if (id && (!agents.has(id) || agent.updatedAt >= (agents.get(id)?.updatedAt ?? ""))) {
          agents.set(id, agent);
          if (agent.remoteChild) delegates.set(id, parent);
        }
      }
    }
    return { agents, delegates };
  }, [data, environmentKey]);

  const activeDelegates = useMemo(() => [...delegates.keys()].filter((id) => workState(undefined, agents.get(id))?.group === "working"), [agents, delegates]);
  const findLinkedWork = machines.some((machine) => machine.route === "linked");
  const ancestry = useMemo(() => ({ threads, environmentKey, delegates }), [threads, environmentKey, delegates]);
  const roster = useMemo(() => workRoots(Object.values(bots), tasks, records), [bots, tasks, records]);
  const [origins, setOrigins] = useState<Record<string, RoutineOrigin>>({});
  const requested = useRef(new Map<string, { phase: string; stamp: string; complete: boolean }>());

  // T3 labels the dispatch in the projection, not in the shell. The existing preview batch
  // supplies that link. Check new runs and state transitions, never every streamed message.
  useEffect(() => {
    if (connection !== "open") {
      requested.current.clear();
      return;
    }
    const candidates = routineWorkRoots(ancestry, roster, Date.now(), activeDelegates, findLinkedWork).flatMap(({ thread, recent }) => {
      if (origins[thread.id]) return [];
      const phase = `${thread.latestRunId}:${thread.activityRunStatus ?? thread.status}:${recent}`;
      const stamp = thread.updatedAt;
      const previous = requested.current.get(thread.id);
      if (previous?.phase === phase && (previous.complete || previous.stamp === stamp)) return [];
      const read = { phase, stamp, complete: false };
      requested.current.set(thread.id, read);
      return [{ id: thread.id, read, recent }];
    });
    const readOrigins = async () => {
      for (let start = 0; start < candidates.length; start += 50) {
        const batch = candidates.slice(start, start + 50).filter(({ id, read }) => requested.current.get(id) === read);
        if (!batch.length) continue;
        try {
          const previews = await api.threadPreviews(Object.fromEntries(batch.map(({ id, read }) => [id, read.stamp])));
          const found = batch.flatMap(({ id, read, recent }) => {
            if (requested.current.get(id) !== read) return [];
            const preview = previews[id];
            const work = preview?.remoteWork;
            const visible = recent || work?.kind === "active" || (work?.kind === "done" && Date.parse(work.at) >= Date.now() - WORK_DAY);
            read.complete = !!preview && (recent || !preview.routineOrigin || visible);
            return preview?.routineOrigin && visible ? [[id, preview.routineOrigin] as const] : [];
          });
          if (found.length) setOrigins((prev) => ({ ...prev, ...Object.fromEntries(found) }));
        } catch {
          for (const { id, read } of batch) if (requested.current.get(id) === read) requested.current.delete(id);
        }
      }
    };
    void readOrigins();
  }, [activeDelegates, ancestry, connection, findLinkedWork, origins, roster]);

  const roots = useMemo(() => {
    const next = new Map(roster.roots);
    for (const [id, routine] of Object.entries(origins)) {
      const bot = roster.unbound.get(routine.taskId);
      if (bot && !next.has(id)) next.set(id, bot);
    }
    return next;
  }, [roster, origins]);

  const familyIds = [...roots.keys()].sort().join("\n");
  useEffect(() => {
    if (connection !== "open" || !familyIds) return;
    for (const id of familyIds.split("\n")) void loadThreadFamily(id);
  }, [connection, familyIds]);

  const groupMachines = useApp((s) => s.threadGroups);
  const groups = useMemo(() => botGroups(Object.values(bots), ancestry, groupMachines), [bots, ancestry, groupMachines]);
  const ownerOf = (id: string) => workOwner(id, ancestry, roots, groups);
  const routes = new Map(machines.map((machine) => [machine.environmentId, machine.route]));
  const linkedTargets = [...agents].flatMap(([id, agent]) => {
    const environmentId = agent.remoteChild?.environmentId;
    return environmentId && routes.get(environmentId) === "linked" && workState(undefined, agent)?.group === "working" && ownerOf(id) ? [id] : [];
  }).sort().join("\n");
  const linkedRequests = useLinkedWorkRequests(linkedTargets, connection === "open");

  // Parent projections supply native child outcomes and delegation edges missing from older shells.
  // With another machine linked or paired, those edges also drive the sidebar count.
  const watched = useRef(new Map<string, () => void>());
  useEffect(() => () => {
    for (const release of watched.current.values()) release();
    watched.current.clear();
  }, []);
  useEffect(() => {
    const wanted = new Set<string>();
    const peers = machines.some((machine) => !machine.local);
    if (connection === "open" && (open || peers)) {
      const now = Date.now();
      if (peers) {
        for (const id of [...roots.keys(), ...delegates.keys()]) {
          const thread = threads[id];
          if (thread && !thread.archivedAt && (!thread.environmentId || routes.get(thread.environmentId) === "direct") && ownerOf(id)) wanted.add(id);
        }
      }
      for (const thread of Object.values(threads)) {
        if (thread.environmentId && routes.get(thread.environmentId) !== "direct") continue;
        const parent = thread.lineage?.parentThreadId;
        const state = recentWork(thread, now);
        if (thread.archivedAt || (Date.parse(thread.updatedAt) < now - WORK_DAY && !state) || !ownerOf(thread.id)) continue;
        if (open && parent && thread.lineage.relationshipToParent === "subagent") wanted.add(parent);
        if ((open && state) || peers) wanted.add(thread.id);
      }
    }
    for (const [id, release] of watched.current) {
      if (wanted.has(id)) continue;
      release();
      watched.current.delete(id);
    }
    for (const id of wanted) if (!watched.current.has(id)) watched.current.set(id, watchThread(id));
  });

  const rows: WorkRow[] = [];
  for (const id of new Set([...Object.keys(threads), ...agents.keys()])) {
    const thread = threads[id];
    const agent = agents.get(id);
    // A remote transcript projection is not a shell. Its live status comes from the paired feed.
    const shell = thread?.environmentId ? remote[id] : thread;
    if (!shell && !agent?.remoteChild) continue;
    // T3's move and feedback cards wait on the user without a pending request on the shell.
    const state = workState(withPendingCard(shell, shell ? pendingCardFor({ threadData: data, previews }, id) : null), agent);
    if (!state) continue;
    const bot = ownerOf(id);
    if (!bot) continue;
    const child = agent?.remoteChild;
    const route = child ? routes.get(child.environmentId) : undefined;
    const inApp = !child || !!shell || route === "linked" || route === "direct";
    const common = { id, bot, title: shell?.title || agent?.title || thread?.title || "Untitled thread", inApp, threadGroup: threadGroupOf(shell, groupMachines), place: placeOf(shell) };
    if (route === "linked" && state.group === "working" && linkedRequests[id] && agent) {
      rows.push({ ...common, group: "needs", status: "Needs you", request: { kind: "linked" }, at: agent.updatedAt });
    } else rows.push({ ...common, ...state });
  }
  return rows.sort(compareWork);
}
