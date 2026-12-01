import path from "node:path";

type Project = { id: string; workspaceRoot?: string };
type Row = Record<string, any>;

function inside(root: string, candidate: string) {
  if (!path.isAbsolute(candidate)) return false;
  const relative = path.relative(root, candidate);
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep));
}

/** Shared T3 access is for one owner. These rules keep its project and conversation lists scoped. */
export function profileProjectView({ ownRoot, sharedRoots }: { ownRoot?: string; sharedRoots: string[] }) {
  const roots = sharedRoots.map(root => path.resolve(root));
  const own = ownRoot && path.resolve(ownRoot);
  return (project: Project) => {
    if (!project.workspaceRoot) return !own;
    if (own) return inside(own, project.workspaceRoot);
    return !roots.some(root => inside(root, project.workspaceRoot!));
  };
}

const snapshots = new Set(["orchestration.subscribeShell", "orchestration.getShellSnapshot", "orchestration.getArchivedShellSnapshot",
  "orchestration.getOlderSettledThreads", "orchestration.getThreadFamily", "scheduledTasks.subscribe"]);
const threadReads = new Set(["orchestration.getThreadProjection", "orchestration.subscribeThread"]);

const denied = (requestId: string) => ({
  _tag: "Exit", requestId, exit: {
    _tag: "Failure", cause: [{ _tag: "Fail", error: { message: "This conversation is outside the current profile" } }],
  },
});

export function createProfileRpcView(allowsProject: (project: Project) => boolean, initial: Project[]) {
  const known = new Map<string, boolean>(initial.map(project => [project.id, allowsProject(project)]));
  const threadProjects = new Map<string, string>();
  const requests = new Map<string, string>();
  const blockedStreams = new Set<string>();
  const projectVisible = (projectId: unknown) => typeof projectId === "string" && known.get(projectId) === true;
  const threadVisible = (thread: Row) => {
    if (typeof thread?.id === "string" && typeof thread.projectId === "string") threadProjects.set(thread.id, thread.projectId);
    return projectVisible(thread?.projectId);
  };
  function track(project: Project) {
    const allowed = project.workspaceRoot ? allowsProject(project) : (known.get(project.id) ?? false);
    known.set(project.id, allowed);
    return allowed;
  }
  function scopeLists(payload: Row): Row | null {
    if (payload.kind === "snapshot" && payload.snapshot) return { ...payload, snapshot: scopeLists(payload.snapshot) };
    if (payload.kind === "project.updated") return payload.project && track(payload.project) ? payload : null;
    if (payload.kind === "project.removed") {
      const visible = projectVisible(payload.projectId);
      known.delete(payload.projectId);
      return visible ? payload : null;
    }
    if (payload.kind === "thread.updated") return threadVisible(payload.thread) ? payload : null;
    if (payload.kind === "thread.removed") {
      const visible = projectVisible(threadProjects.get(payload.threadId));
      threadProjects.delete(payload.threadId);
      return visible ? payload : null;
    }
    return {
      ...payload,
      ...(Array.isArray(payload.projects) ? { projects: payload.projects.filter(track) } : {}),
      ...(Array.isArray(payload.threads) ? { threads: payload.threads.filter(threadVisible) } : {}),
      ...(Array.isArray(payload.tasks) ? { tasks: payload.tasks.filter((task: Row) => projectVisible(task.projectId)) } : {}),
      ...(Array.isArray(payload.counts) && payload.counts.some((count: Row) => typeof count?.projectId === "string")
        ? { counts: payload.counts.filter((count: Row) => projectVisible(count.projectId)) } : {}),
    };
  }
  function parse(text: string): Row | Row[] | undefined {
    try {
      const value = JSON.parse(text);
      return value && typeof value === "object" ? value : undefined;
    } catch { return undefined; }
  }
  function request(text: string) {
    const frame = parse(text);
    if (!frame) return { forward: text, replies: [] };
    const replies: Row[] = [];
    const entries = Array.isArray(frame) ? frame : [frame];
    const allowed = entries.filter(message => {
      if (!message || typeof message !== "object") return true;
      if (message._tag !== "Request" || typeof message.id !== "string") return true;
      const threadId = message.payload?.threadId ?? message.payload?.command?.threadId;
      const projectId = message.payload?.projectId ?? message.payload?.command?.projectId ?? threadProjects.get(threadId);
      if (typeof projectId === "string" && known.get(projectId) === false) {
        replies.push(denied(message.id));
        return false;
      }
      if (snapshots.has(message.tag) || threadReads.has(message.tag)) requests.set(message.id, message.tag);
      return true;
    });
    return { forward: allowed.length ? replies.length ? JSON.stringify(Array.isArray(frame) ? allowed : allowed[0]) : text : null, replies };
  }
  function response(text: string) {
    const frame = parse(text);
    if (!frame) return { forward: text, interrupts: [] };
    const interrupts: Row[] = [];
    const entries = Array.isArray(frame) ? frame : [frame];
    const filtered = entries.flatMap(message => {
      const id = message?.requestId;
      if (typeof id !== "string") return [message];
      if (blockedStreams.has(id)) {
        if (message._tag === "Exit") blockedStreams.delete(id);
        return [];
      }
      const tag = requests.get(id);
      if (!tag) return [message];
      if (message._tag === "Exit") requests.delete(id);
      if (message._tag === "Chunk" && Array.isArray(message.values)) {
        if (threadReads.has(tag)) {
          if (message.values.some((value: Row) => value?.projection?.thread && !threadVisible(value.projection.thread))) {
            blockedStreams.add(id);
            requests.delete(id);
            interrupts.push({ _tag: "Interrupt", requestId: id });
            return [denied(id)];
          }
          return [message];
        }
        // Even an empty Chunk needs an Ack from the browser to continue the stream.
        return [{ ...message, values: message.values.flatMap((value: Row) => value && typeof value === "object" ? scopeLists(value) ?? [] : [value]) }];
      }
      if (message._tag !== "Exit" || message.exit?._tag !== "Success" || !message.exit.value) return [message];
      const value = message.exit.value;
      if (threadReads.has(tag)) return value.thread && !threadVisible(value.thread) ? [denied(id)] : [message];
      return [{ ...message, exit: { ...message.exit, value: scopeLists(value) } }];
    });
    return { forward: filtered.length ? JSON.stringify(Array.isArray(frame) ? filtered : filtered[0]) : null, interrupts };
  }
  return { request, response };
}
